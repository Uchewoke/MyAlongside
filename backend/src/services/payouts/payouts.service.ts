/**
 * Mentor payouts: Stripe Connect Express onboarding, payout batches
 * (preview → approve → execute), donations to the pool, CSV export and the
 * mentor earnings dashboard.
 *
 * Payout eligibility requires the Connect account to have payouts enabled,
 * an active `transfers` capability, details submitted and no outstanding
 * tax-identity requirements (Stripe collects the W-9 and issues 1099s).
 * Mentors only receive transfers, so card `charges_enabled` is recorded but
 * not required.
 */

import type Stripe from "stripe";
import { prisma } from "../../lib/prisma";
import { getStripe, FRONTEND_URL } from "../../lib/stripe";
import { withRls, SYSTEM, adminCtx, type Tx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig } from "../../lib/platform-settings";
import { registerStripeHandler } from "../billing/stripe-webhooks";
import { monthKey } from "../billing/billing.service";
import { rollingRating } from "../credentialing/ladder";
import { planPayout, type MentorBalance } from "./rules";
import { evaluateMonth, aliasFor } from "./earnings.service";

export class PayoutError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// ── Connect onboarding ────────────────────────────────────────────────────────

export function accountReadiness(account: Pick<Stripe.Account, "charges_enabled" | "payouts_enabled" | "details_submitted" | "requirements" | "capabilities">) {
  const due = [...(account.requirements?.currently_due ?? []), ...(account.requirements?.past_due ?? [])];
  const taxInfoComplete = Boolean(account.details_submitted) && !due.some((r) => /tax|tin|ssn|id_number/i.test(r));
  const transfersActive = account.capabilities?.transfers === "active";
  return {
    chargesEnabled: Boolean(account.charges_enabled),
    payoutsEnabled: Boolean(account.payouts_enabled),
    detailsSubmitted: Boolean(account.details_submitted),
    taxInfoComplete,
    payoutEligible: Boolean(account.payouts_enabled) && transfersActive && taxInfoComplete && !account.requirements?.disabled_reason,
  };
}

export async function startOnboarding(userId: string): Promise<{ url: string }> {
  const level = await withRls(SYSTEM, (tx) => tx.mentorCredentialProfile.findUnique({ where: { userId }, select: { level: true } }));
  if (!level || level.level < 2) throw new PayoutError("Payouts open at Certified Alongside Mentor (Level 2). Volunteers can still see their impact stats.", 403);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  const stripe = getStripe();
  let account = await withRls(SYSTEM, (tx) => tx.mentorPayoutAccount.findUnique({ where: { userId } }));
  if (!account) {
    const acct = await stripe.accounts.create(
      {
        type: "express",
        country: "US",
        email: user.email,
        business_type: "individual",
        capabilities: { transfers: { requested: true } },
        metadata: { userId },
      },
      { idempotencyKey: `connect-account-${userId}` }
    );
    account = await withRls(SYSTEM, async (tx) => {
      const a = await tx.mentorPayoutAccount.create({ data: { userId, stripeAccountId: acct.id } });
      await writeAuditLogTx(tx, { userId, action: "PAYOUT_ACCOUNT_CREATED", resource: "MentorPayoutAccount", resourceId: a.id });
      return a;
    });
  }
  const link = await stripe.accountLinks.create({
    account: account.stripeAccountId,
    type: "account_onboarding",
    refresh_url: `${FRONTEND_URL}/mentor/earnings?onboarding=refresh`,
    return_url: `${FRONTEND_URL}/mentor/earnings?onboarding=done`,
  });
  return { url: link.url };
}

export async function dashboardLoginLink(userId: string): Promise<{ url: string }> {
  const account = await withRls(SYSTEM, (tx) => tx.mentorPayoutAccount.findUnique({ where: { userId } }));
  if (!account) throw new PayoutError("Set up payouts first.", 404);
  const link = await getStripe().accounts.createLoginLink(account.stripeAccountId);
  return { url: link.url };
}

export async function syncAccount(tx: Tx, acct: Stripe.Account) {
  const existing = await tx.mentorPayoutAccount.findUnique({ where: { stripeAccountId: acct.id } });
  if (!existing) return;
  const r = accountReadiness(acct);
  await tx.mentorPayoutAccount.update({ where: { id: existing.id }, data: r });
  if (existing.payoutEligible !== r.payoutEligible) {
    await writeAuditLogTx(tx, { userId: existing.userId, action: r.payoutEligible ? "PAYOUT_ACCOUNT_ELIGIBLE" : "PAYOUT_ACCOUNT_INELIGIBLE", resource: "MentorPayoutAccount", resourceId: existing.id, afterState: r });
  }
}

registerStripeHandler(async (tx, event) => {
  if (event.type !== "account.updated") return false;
  await syncAccount(tx, event.data.object as Stripe.Account);
  return true;
});

/** Manual refresh (also useful when returning from onboarding before the webhook lands). */
export async function refreshAccount(userId: string) {
  const account = await withRls(SYSTEM, (tx) => tx.mentorPayoutAccount.findUnique({ where: { userId } }));
  if (!account) return null;
  const acct = await getStripe().accounts.retrieve(account.stripeAccountId);
  await withRls(SYSTEM, (tx) => syncAccount(tx, acct));
  return accountReadiness(acct);
}

export async function setDonation(userId: string, donateToPool: boolean, donatePercent: number) {
  if (!Number.isInteger(donatePercent) || donatePercent < 1 || donatePercent > 100) throw new PayoutError("Choose 1–100%.");
  await withRls(SYSTEM, async (tx) => {
    const acct = await tx.mentorPayoutAccount.findUnique({ where: { userId } });
    if (!acct) {
      // Donating 100% doesn't require a Stripe account; store the preference on a placeholder-free row later.
      throw new PayoutError("Set up payouts first (donations are taken from your payouts).", 409);
    }
    await tx.mentorPayoutAccount.update({ where: { id: acct.id }, data: { donateToPool, donatePercent } });
    await writeAuditLogTx(tx, { userId, action: "PAYOUT_DONATION_PREFERENCE", resource: "MentorPayoutAccount", resourceId: acct.id, afterState: { donateToPool, donatePercent } });
  });
}

// ── Batches ───────────────────────────────────────────────────────────────────

async function balances(tx: Tx): Promise<{ balances: MentorBalance[]; eventIds: Map<string, string[]> }> {
  const events = await tx.earningEvent.findMany({ where: { status: "AVAILABLE", payoutId: null }, select: { id: true, mentorId: true, amountCents: true } });
  const sums = new Map<string, number>();
  const ids = new Map<string, string[]>();
  for (const e of events) {
    sums.set(e.mentorId, (sums.get(e.mentorId) ?? 0) + e.amountCents);
    ids.set(e.mentorId, [...(ids.get(e.mentorId) ?? []), e.id]);
  }
  const mentorIds = [...sums.keys()];
  const [accounts, profiles] = await Promise.all([
    tx.mentorPayoutAccount.findMany({ where: { userId: { in: mentorIds } } }),
    tx.mentorCredentialProfile.findMany({ where: { userId: { in: mentorIds } }, select: { userId: true, payoutsPaused: true } }),
  ]);
  const acctBy = new Map(accounts.map((a: any) => [a.userId, a]));
  const pausedBy = new Map(profiles.map((p: any) => [p.userId, p.payoutsPaused]));
  return {
    balances: mentorIds.map((id) => {
      const a: any = acctBy.get(id);
      return {
        mentorId: id,
        availableCents: sums.get(id)!,
        payoutEligible: Boolean(a?.payoutEligible),
        payoutsPaused: Boolean(pausedBy.get(id)),
        donateToPool: Boolean(a?.donateToPool),
        donatePercent: a?.donatePercent ?? 100,
      };
    }),
    eventIds: ids,
  };
}

/** Build a DRAFT batch from all AVAILABLE, unbatched earnings. Skipped mentors roll over. */
export async function createBatch(periodMonth: string, createdById: string | null) {
  const config = await getMonetizationConfig();
  return withRls(createdById ? adminCtx(createdById) : SYSTEM, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('payout_batch'))`;
    const open = await tx.payoutBatch.findFirst({ where: { status: { in: ["DRAFT", "APPROVED", "EXECUTING"] } } });
    if (open) throw new PayoutError(`Batch ${open.id} (${open.periodMonth}) is still ${open.status.toLowerCase()}.`, 409);
    const { balances: bals, eventIds } = await balances(tx);
    const plans = bals.map((b) => planPayout(b, config.payouts.minPayoutCents));
    const toPay = plans.filter((p) => p.status === "PAY");
    const batch = await tx.payoutBatch.create({ data: { periodMonth, createdById, totalCents: toPay.reduce((s, p) => s + p.grossCents, 0) } });
    for (const p of toPay) {
      const payout = await tx.payout.create({ data: { batchId: batch.id, mentorId: p.mentorId, amountCents: p.transferCents, donatedCents: p.donatedCents } });
      await tx.earningEvent.updateMany({ where: { id: { in: eventIds.get(p.mentorId)! }, status: "AVAILABLE", payoutId: null }, data: { payoutId: payout.id } });
    }
    await writeAuditLogTx(tx, { userId: createdById ?? undefined, action: "PAYOUT_BATCH_CREATED", resource: "PayoutBatch", resourceId: batch.id, metadata: { periodMonth, payouts: toPay.length, skipped: plans.length - toPay.length, totalCents: batch.totalCents } });
    return { batch, planned: plans };
  });
}

export async function getBatch(adminId: string, batchId: string) {
  return withRls(adminCtx(adminId), async (tx) => {
    const batch = await tx.payoutBatch.findUnique({ where: { id: batchId }, include: { payouts: true } });
    if (!batch) throw new PayoutError("Batch not found.", 404);
    const users = await tx.user.findMany({ where: { id: { in: batch.payouts.map((p: any) => p.mentorId) } }, select: { id: true, name: true, email: true } });
    const byId = new Map(users.map((u: any) => [u.id, u]));
    return { ...batch, payouts: batch.payouts.map((p: any) => ({ ...p, mentor: byId.get(p.mentorId) ?? null })) };
  });
}

/** Dual control: the admin who approves can't be the one who created the batch. */
export async function approveBatch(adminId: string, batchId: string) {
  await withRls(adminCtx(adminId), async (tx) => {
    const b = await tx.payoutBatch.findUnique({ where: { id: batchId } });
    if (!b || b.status !== "DRAFT") throw new PayoutError("Only draft batches can be approved.", 409);
    if (b.createdById && b.createdById === adminId) throw new PayoutError("A different admin must approve this batch.", 403);
    await tx.payoutBatch.update({ where: { id: b.id }, data: { status: "APPROVED", approvedById: adminId, approvedAt: new Date() } });
    await writeAuditLogTx(tx, { userId: adminId, action: "PAYOUT_BATCH_APPROVED", resource: "PayoutBatch", resourceId: b.id });
  });
}

export async function cancelBatch(adminId: string, batchId: string) {
  await withRls(adminCtx(adminId), async (tx) => {
    const b = await tx.payoutBatch.findUnique({ where: { id: batchId }, include: { payouts: true } });
    if (!b || !["DRAFT", "APPROVED"].includes(b.status)) throw new PayoutError("Only unexecuted batches can be canceled.", 409);
    await tx.earningEvent.updateMany({ where: { payoutId: { in: b.payouts.map((p: any) => p.id) }, status: "AVAILABLE" }, data: { payoutId: null } });
    await tx.payout.updateMany({ where: { batchId: b.id }, data: { status: "SKIPPED", failureReason: "Batch canceled" } });
    await tx.payoutBatch.update({ where: { id: b.id }, data: { status: "FAILED" } });
    await writeAuditLogTx(tx, { userId: adminId, action: "PAYOUT_BATCH_CANCELED", resource: "PayoutBatch", resourceId: b.id });
  });
}

/**
 * Execute an APPROVED batch. Each payout's amount is recomputed from its
 * still-AVAILABLE events at execution time, so anything reversed between
 * approval and execution (refund/dispute) is excluded. Transfers use an
 * idempotency key per payout, so a crashed run can be safely re-executed.
 */
export async function executeBatch(adminId: string | null, batchId: string) {
  const config = await getMonetizationConfig();
  const batch = await withRls(adminId ? adminCtx(adminId) : SYSTEM, async (tx) => {
    const b = await tx.payoutBatch.findUnique({ where: { id: batchId }, include: { payouts: true } });
    if (!b || !["APPROVED", "EXECUTING"].includes(b.status)) throw new PayoutError("Approve the batch before executing it.", 409);
    await tx.payoutBatch.update({ where: { id: b.id }, data: { status: "EXECUTING" } });
    await writeAuditLogTx(tx, { userId: adminId ?? undefined, action: "PAYOUT_BATCH_EXECUTING", resource: "PayoutBatch", resourceId: b.id });
    return b;
  });

  let paid = 0;
  let failed = 0;
  let unresolved = 0;
  for (const payout of batch.payouts) {
    if (payout.status !== "PENDING") continue;
    const outcome = await executePayout(batch.id, payout.id, config);
    if (outcome === "paid") paid++;
    else if (outcome === "failed") failed++;
    else if (outcome === "unresolved") unresolved++;
  }

  await withRls(SYSTEM, async (tx) => {
    // A payout whose transfer outcome is unknown keeps the batch EXECUTING so
    // it can be re-run safely (same amount, same idempotency key).
    const status = unresolved > 0 ? "EXECUTING" : failed > 0 && paid === 0 ? "FAILED" : "COMPLETED";
    await tx.payoutBatch.update({ where: { id: batch.id }, data: { status, ...(status === "EXECUTING" ? {} : { executedAt: new Date() }) } });
    await writeAuditLogTx(tx, { userId: adminId ?? undefined, action: `PAYOUT_BATCH_${status}`, resource: "PayoutBatch", resourceId: batch.id, metadata: { paid, failed, unresolved } });
  });
  return { paid, failed, unresolved };
}

/** Stripe errors that prove no transfer was made. Anything else (network, 5xx) is ambiguous. */
const DEFINITIVE_STRIPE_ERRORS = new Set(["StripeInvalidRequestError", "StripePermissionError", "StripeAuthenticationError", "StripeCardError"]);

/** Row lock on the payout. Refunds (clawback.ts) take the same lock, so the two serialize. */
export async function lockPayout(tx: Tx, payoutId: string) {
  await tx.$queryRaw`SELECT id FROM "Payout" WHERE id = ${payoutId} FOR UPDATE`;
  return tx.payout.findUniqueOrThrow({ where: { id: payoutId } });
}

/**
 * One payout, crash-safe:
 *  A. (locked) freeze the amount from still-AVAILABLE earnings and set
 *     transferStartedAt BEFORE talking to Stripe;
 *  B. transfer with idempotency key = payout id; on a re-run, look up any
 *     transfer already made for this payout first (keys expire after 24h);
 *  C. (locked) mark this payout's still-AVAILABLE earnings PAID.
 * A refund that arrives after A becomes a CLAWBACK (see clawback.ts), so money
 * already sent is netted against the next payout instead of being lost.
 */
async function executePayout(
  batchId: string,
  payoutId: string,
  config: Awaited<ReturnType<typeof getMonetizationConfig>>
): Promise<"paid" | "failed" | "skipped" | "unresolved" | "noop"> {
  const prep = await withRls(SYSTEM, async (tx) => {
    const current = await lockPayout(tx, payoutId);
    if (current.status !== "PENDING") return { kind: "noop" as const };
    const acct = await tx.mentorPayoutAccount.findUnique({ where: { userId: current.mentorId } });
    if (current.transferStartedAt) {
      // Resuming: the amount was frozen before the earlier attempt.
      return { kind: "go" as const, mentorId: current.mentorId, acct, transferCents: current.amountCents, donatedCents: current.donatedCents };
    }
    const events = await tx.earningEvent.findMany({ where: { payoutId, status: "AVAILABLE" } });
    const gross = events.reduce((sum: number, e: any) => sum + e.amountCents, 0);
    const profile = await tx.mentorCredentialProfile.findUnique({ where: { userId: current.mentorId } });
    const plan = planPayout(
      {
        mentorId: current.mentorId,
        availableCents: gross,
        payoutEligible: Boolean(acct?.payoutEligible),
        payoutsPaused: Boolean(profile?.payoutsPaused),
        donateToPool: Boolean(acct?.donateToPool),
        donatePercent: acct?.donatePercent ?? 100,
      },
      config.payouts.minPayoutCents
    );
    if (plan.status === "SKIP") {
      await tx.earningEvent.updateMany({ where: { payoutId, status: "AVAILABLE" }, data: { payoutId: null } });
      await tx.payout.update({ where: { id: payoutId }, data: { status: "SKIPPED", failureReason: plan.reason, amountCents: 0, donatedCents: 0 } });
      await writeAuditLogTx(tx, { action: "PAYOUT_SKIPPED", resource: "Payout", resourceId: payoutId, metadata: { reason: plan.reason } });
      return { kind: "skip" as const };
    }
    await tx.payout.update({ where: { id: payoutId }, data: { amountCents: plan.transferCents, donatedCents: plan.donatedCents, transferStartedAt: new Date() } });
    await writeAuditLogTx(tx, { action: "PAYOUT_TRANSFER_STARTED", resource: "Payout", resourceId: payoutId, metadata: { transferCents: plan.transferCents, donatedCents: plan.donatedCents } });
    return { kind: "go" as const, mentorId: current.mentorId, acct, transferCents: plan.transferCents, donatedCents: plan.donatedCents };
  });
  if (prep.kind === "noop") return "noop";
  if (prep.kind === "skip") return "skipped";

  let transferId: string | null = null;
  if (prep.transferCents > 0) {
    const stripe = getStripe();
    const group = `payout_${payoutId}`;
    try {
      const existing = await stripe.transfers.list({ transfer_group: group, limit: 1 });
      const transfer =
        existing.data[0] ??
        (await stripe.transfers.create(
          {
            amount: prep.transferCents,
            currency: config.pricing.currency,
            destination: prep.acct!.stripeAccountId,
            transfer_group: group,
            metadata: { payoutId, batchId, mentorId: prep.mentorId },
          },
          { idempotencyKey: `payout-${payoutId}` }
        ));
      transferId = transfer.id;
    } catch (err) {
      const type = (err as { type?: string }).type ?? "";
      const message = (err as Error).message.slice(0, 500);
      if (!DEFINITIVE_STRIPE_ERRORS.has(type)) {
        // Unknown outcome: stay PENDING with transferStartedAt so a re-run reuses the same amount and key.
        await withRls(SYSTEM, (tx) =>
          writeAuditLogTx(tx, { action: "PAYOUT_TRANSFER_UNRESOLVED", resource: "Payout", resourceId: payoutId, metadata: { error: message.slice(0, 300) } })
        );
        return "unresolved";
      }
      await withRls(SYSTEM, async (tx) => {
        await lockPayout(tx, payoutId);
        await tx.earningEvent.updateMany({ where: { payoutId, status: "AVAILABLE" }, data: { payoutId: null } });
        await tx.payout.update({ where: { id: payoutId }, data: { status: "FAILED", failureReason: message } });
        await writeAuditLogTx(tx, { action: "PAYOUT_FAILED", resource: "Payout", resourceId: payoutId, metadata: { error: message.slice(0, 300) } });
      });
      return "failed";
    }
  }

  await withRls(SYSTEM, async (tx) => {
    await lockPayout(tx, payoutId);
    // Only earnings still AVAILABLE on this payout: never resurrect a REVERSED one.
    await tx.earningEvent.updateMany({ where: { payoutId, status: "AVAILABLE" }, data: { status: "PAID" } });
    await tx.payout.update({ where: { id: payoutId }, data: { status: "PAID", stripeTransferId: transferId } });
    if (prep.donatedCents > 0) {
      await tx.scholarshipPoolEntry.upsert({
        where: { idempotencyKey: `mentor-donation:${payoutId}` },
        update: {},
        create: { type: "MENTOR_DONATION", amountCents: prep.donatedCents, sourceUserId: prep.mentorId, idempotencyKey: `mentor-donation:${payoutId}`, note: "Mentor donated earnings" },
      });
    }
    await writeAuditLogTx(tx, { action: "PAYOUT_PAID", resource: "Payout", resourceId: payoutId, metadata: { transferId, transferCents: prep.transferCents, donatedCents: prep.donatedCents } });
  });
  return "paid";
}

export async function listBatches(adminId: string) {
  return withRls(adminCtx(adminId), (tx) => tx.payoutBatch.findMany({ orderBy: { createdAt: "desc" }, take: 50 }));
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  // Neutralize spreadsheet formula injection, then quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function batchCsv(adminId: string, batchId: string): Promise<string> {
  const b = await getBatch(adminId, batchId);
  const accounts = await withRls(adminCtx(adminId), (tx) => tx.mentorPayoutAccount.findMany({ where: { userId: { in: b.payouts.map((p: any) => p.mentorId) } } }));
  const acctBy = new Map(accounts.map((a: any) => [a.userId, a.stripeAccountId]));
  const header = ["batch_id", "period", "mentor_id", "mentor_name", "mentor_email", "stripe_account", "transfer_cents", "donated_cents", "status", "stripe_transfer_id", "failure_reason"];
  const rows = b.payouts.map((p: any) =>
    [b.id, b.periodMonth, p.mentorId, p.mentor?.name, p.mentor?.email, acctBy.get(p.mentorId), p.amountCents, p.donatedCents, p.status, p.stripeTransferId, p.failureReason].map(csvCell).join(",")
  );
  await withRls(adminCtx(adminId), (tx) => writeAuditLogTx(tx, { userId: adminId, action: "PAYOUT_BATCH_EXPORTED", resource: "PayoutBatch", resourceId: b.id }));
  return [header.join(","), ...rows].join("\n");
}

// ── Mentor dashboard ──────────────────────────────────────────────────────────

export async function mentorEarningsDashboard(userId: string) {
  const config = await getMonetizationConfig();
  const thisMonth = monthKey(new Date());

  // User-context RLS: a mentor can only ever see their own rows here.
  const own = await withRls({ role: "MENTOR", userId }, async (tx) => {
    const [events, payouts, account, profile, ratings] = await Promise.all([
      tx.earningEvent.findMany({ where: { mentorId: userId }, orderBy: { createdAt: "desc" }, take: 500 }),
      tx.payout.findMany({ where: { mentorId: userId }, orderBy: { createdAt: "desc" }, take: 24 }),
      tx.mentorPayoutAccount.findUnique({ where: { userId } }),
      tx.mentorCredentialProfile.findUnique({ where: { userId } }),
      // Ratings aren't readable by mentors (only aggregates) — computed below as SYSTEM.
      Promise.resolve(null),
    ]);
    return { events, payouts, account, profile, ratings };
  });
  const ratingScores = await withRls(SYSTEM, (tx) => tx.mentorRating.findMany({ where: { mentorId: userId, createdAt: { gte: new Date(Date.now() - 365 * 86_400_000) } }, select: { score: true } }));
  const rating = rollingRating(ratingScores.map((r: any) => r.score));

  const level = own.profile?.level ?? 0;
  const { pairs } = await evaluateMonth(thisMonth, userId);
  const projected = pairs.reduce((s, p) => s + (p.earning?.amountCents ?? 0), 0);
  const sum = (pred: (e: any) => boolean) => own.events.filter(pred).reduce((s: number, e: any) => s + e.amountCents, 0);

  return {
    level,
    isVolunteer: level < 2,
    payoutsPaused: Boolean(own.profile?.payoutsPaused),
    account: own.account
      ? { payoutEligible: own.account.payoutEligible, payoutsEnabled: own.account.payoutsEnabled, taxInfoComplete: own.account.taxInfoComplete, donateToPool: own.account.donateToPool, donatePercent: own.account.donatePercent }
      : null,
    currentMonth: {
      periodMonth: thisMonth,
      projectedCents: projected,
      breakdown: pairs.map((p) => ({ menteeAlias: aliasFor(p.menteeId), qualifyingWeeks: p.qualifyingWeeks, requiredWeeks: p.requiredWeeks, projectedCents: p.earning?.amountCents ?? 0, status: p.reason })),
    },
    pendingCents: sum((e) => e.status === "PENDING"),
    availableCents: sum((e) => e.status === "AVAILABLE"),
    paidCents: sum((e) => e.status === "PAID"),
    minPayoutCents: config.payouts.minPayoutCents,
    payoutDay: config.payouts.payoutDayOfMonth,
    events: own.events.slice(0, 100).map((e: any) => ({ id: e.id, type: e.type, amountCents: e.amountCents, status: e.status, periodMonth: e.periodMonth, menteeAlias: e.menteeAlias, availableAt: e.availableAt, reason: e.reason })),
    payouts: own.payouts.map((p: any) => ({ id: p.id, amountCents: p.amountCents, donatedCents: p.donatedCents, status: p.status, createdAt: p.createdAt })),
    bonusProgress: {
      quality: { rating: rating.average, ratings: rating.count, needRating: config.payouts.qualityMinRating, needRatings: config.payouts.qualityMinRatings, bonusPercent: config.payouts.qualityBonusPercent },
      retentionMonthsNeeded: config.payouts.retentionConsecutiveMonths,
    },
    impact: {
      menteesSupported: new Set(pairs.map((p) => p.menteeId)).size,
      activeWeeksThisMonth: pairs.reduce((s, p) => s + p.qualifyingWeeks, 0),
    },
  };
}
