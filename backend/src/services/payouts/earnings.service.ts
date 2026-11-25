/**
 * Earnings computation (mentor_payouts). Loads data, applies the pure rules
 * in rules.ts, and writes EarningEvents with deterministic idempotency keys,
 * so the nightly job can run any number of times.
 *
 * Mentor pay requires all three flags: pricing (paid plans), credentialing
 * (levels decide who is paid) and payouts.
 */

import { prisma } from "../../lib/prisma";
import { withRls, SYSTEM, type Tx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig, isFeatureEnabled } from "../../lib/platform-settings";
import { sha256Hex } from "../../lib/secure-crypto";
import { monthKey, monthRange } from "../billing/billing.service";
import { rollingRating } from "../credentialing/ladder";
import {
  applyCaps,
  availableAt,
  bucketsOverlapping,
  eligiblePlanByBucket,
  evaluatePair,
  menteeAlias,
  qualityBonusCents,
  retentionBonusDue,
  sessionEarningCents,
  weekBuckets,
  type PairEarning,
  type PaymentLite,
  type SubLite,
} from "./rules";

export async function payoutsEnabled(): Promise<boolean> {
  const [a, b, c] = await Promise.all([isFeatureEnabled("mentor_payouts"), isFeatureEnabled("credentialing_v2"), isFeatureEnabled("pricing_v2")]);
  return a && b && c;
}

export function previousMonth(periodMonth: string): string {
  const { start } = monthRange(periodMonth);
  return monthKey(new Date(start.getTime() - 86_400_000));
}

export const aliasFor = (menteeId: string) => menteeAlias(menteeId, sha256Hex);

export interface PairResult {
  mentorId: string;
  menteeId: string;
  menteeAlias: string;
  earning: PairEarning | null;
  qualifyingWeeks: number;
  requiredWeeks: number;
  reason: string;
  paymentId: string | null;
  /** Every payment that funded a qualifying week. A refund of ANY of them claws the earning back. */
  paymentIds: string[];
  subscriptionId: string | null;
}

/** Evaluate every (mentor, mentee) pair for a month. No writes. */
export async function evaluateMonth(periodMonth: string, onlyMentorId?: string): Promise<{ pairs: PairResult[]; levels: Map<string, number> }> {
  const config = await getMonetizationConfig();
  const { start, end } = monthRange(periodMonth);
  const buckets = weekBuckets(periodMonth);

  const profiles = await withRls(SYSTEM, (tx) =>
    tx.mentorCredentialProfile.findMany({ where: { level: { gte: 1 }, ...(onlyMentorId ? { userId: onlyMentorId } : {}) }, select: { userId: true, level: true } })
  );
  const levels = new Map<string, number>(profiles.map((p: any) => [p.userId, p.level]));
  if (!profiles.length) return { pairs: [], levels };

  const matches = await prisma.match.findMany({
    where: {
      mentorId: { in: [...levels.keys()] },
      status: { in: ["ACTIVE", "PAUSED", "COMPLETED"] },
      createdAt: { lt: end },
      OR: [{ endedAt: null }, { endedAt: { gte: start } }],
    },
    select: { id: true, mentorId: true, seekerId: true, createdAt: true, activatedAt: true, endedAt: true, conversation: { select: { id: true } } },
  });
  const seekerIds = [...new Set(matches.map((m) => m.seekerId))];

  // Mentor switches: any seeker with >1 mentor overlapping this month.
  const seekerMatchCounts = await prisma.match.groupBy({
    by: ["seekerId"],
    where: { seekerId: { in: seekerIds }, status: { in: ["ACTIVE", "PAUSED", "COMPLETED"] }, createdAt: { lt: end }, OR: [{ endedAt: null }, { endedAt: { gte: start } }] },
    _count: { _all: true },
  });
  const switched = new Set(seekerMatchCounts.filter((g: any) => g._count._all > 1).map((g: any) => g.seekerId));

  const [subs, payments] = await withRls(SYSTEM, async (tx) => {
    const s = await tx.subscription.findMany({ where: { userId: { in: seekerIds } }, include: { plan: { select: { code: true } } } });
    const p = await tx.subscriptionPayment.findMany({ where: { userId: { in: seekerIds }, periodStart: { lt: end }, periodEnd: { gt: start } } });
    return [s, p] as const;
  });

  const convIds = matches.map((m) => m.conversation?.id).filter(Boolean) as string[];
  const messages = await prisma.message.findMany({
    where: { conversationId: { in: convIds }, createdAt: { gte: start, lt: end }, type: "TEXT" },
    select: { conversationId: true, senderId: true, createdAt: true },
  });

  const pairs: PairResult[] = [];
  for (const m of matches) {
    if (!m.conversation) continue;
    const mentorLevel = levels.get(m.mentorId) ?? 0;
    const seekerSubs: SubLite[] = subs
      .filter((s: any) => s.userId === m.seekerId)
      .map((s: any) => ({ id: s.id, planCode: s.plan.code, source: s.source, giftPurchaserUserId: s.giftPurchaserUserId, currentPeriodStart: s.currentPeriodStart, currentPeriodEnd: s.currentPeriodEnd, endedAt: s.endedAt }));
    const seekerPays: PaymentLite[] = payments.filter((p: any) => p.userId === m.seekerId).map((p: any) => ({ id: p.id, subscriptionId: p.subscriptionId, periodStart: p.periodStart, periodEnd: p.periodEnd, status: p.status }));
    const { planByBucket, paymentByBucket, subscriptionByBucket } = eligiblePlanByBucket(seekerSubs, seekerPays, buckets, m.mentorId);
    const held = bucketsOverlapping(m.activatedAt ?? m.createdAt, m.endedAt, buckets);
    const evaluation = evaluatePair(
      {
        periodMonth,
        messages: messages.filter((x) => x.conversationId === m.conversation!.id).map((x) => ({ at: x.createdAt, fromMentor: x.senderId === m.mentorId })),
        heldBuckets: held,
        switched: switched.has(m.seekerId),
        planByBucket,
        mentorLevel,
      },
      config.payouts
    );
    // A month can be funded by two invoices (billing periods rarely align with
    // calendar months); record all of them so either refund reaches this earning.
    const fundingBuckets = evaluation.qualifyingBuckets.length ? evaluation.qualifyingBuckets : [...held];
    const paymentIds = [...new Set(fundingBuckets.map((b) => paymentByBucket.get(b)).filter((x): x is string => Boolean(x)))];
    const fundedBucket = fundingBuckets.find((b) => paymentByBucket.get(b)) ?? fundingBuckets.find((b) => subscriptionByBucket.get(b));
    pairs.push({
      mentorId: m.mentorId,
      menteeId: m.seekerId,
      menteeAlias: aliasFor(m.seekerId),
      earning: evaluation.earning,
      qualifyingWeeks: evaluation.qualifyingWeeks,
      requiredWeeks: evaluation.requiredWeeks,
      reason: evaluation.reason,
      paymentId: paymentIds[0] ?? null,
      paymentIds,
      subscriptionId: fundedBucket !== undefined ? subscriptionByBucket.get(fundedBucket) ?? null : null,
    });
  }
  return { pairs, levels };
}

async function upsertEvent(tx: Tx, data: {
  mentorId: string;
  type: "COMPANION_ACTIVE" | "GUIDE_ACTIVE" | "GUIDE_SESSION" | "RETENTION_BONUS" | "QUALITY_BONUS";
  amountCents: number;
  periodMonth: string;
  idempotencyKey: string;
  basis: Date;
  menteeId?: string | null;
  menteeAlias?: string | null;
  paymentId?: string | null;
  subscriptionId?: string | null;
  liveSessionId?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<boolean> {
  const config = await getMonetizationConfig();
  const exists = await tx.earningEvent.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
  if (exists) return false;
  const ev = await tx.earningEvent.create({
    data: {
      mentorId: data.mentorId,
      type: data.type,
      amountCents: data.amountCents,
      periodMonth: data.periodMonth,
      idempotencyKey: data.idempotencyKey,
      availableAt: availableAt(data.basis, config.payouts),
      menteeId: data.menteeId ?? null,
      menteeAlias: data.menteeAlias ?? null,
      paymentId: data.paymentId ?? null,
      subscriptionId: data.subscriptionId ?? null,
      liveSessionId: data.liveSessionId ?? null,
      metadata: (data.metadata ?? {}) as any,
    },
  });
  await writeAuditLogTx(tx, { action: "EARNING_CREATED", resource: "EarningEvent", resourceId: ev.id, metadata: { mentorId: data.mentorId, type: data.type, amountCents: data.amountCents, periodMonth: data.periodMonth } });
  return true;
}

/**
 * Finalize a closed month: per-mentee earnings (after caps), retention and
 * quality bonuses. Safe to re-run.
 */
export async function finalizeMonth(periodMonth: string, now = new Date()): Promise<{ created: number }> {
  const config = await getMonetizationConfig();
  const { pairs } = await evaluateMonth(periodMonth);
  let created = 0;

  const byMentor = new Map<string, PairResult[]>();
  for (const p of pairs) if (p.earning) byMentor.set(p.mentorId, [...(byMentor.get(p.mentorId) ?? []), p]);

  for (const [mentorId, list] of byMentor) {
    const { paid } = applyCaps(list.map((p) => ({ ...p, plan: p.earning!.plan, qualifyingWeeks: p.earning!.qualifyingWeeks })), config.payouts.caps);
    await withRls(SYSTEM, async (tx) => {
      for (const p of paid) {
        const ok = await upsertEvent(tx, {
          mentorId,
          type: p.earning!.type,
          amountCents: p.earning!.amountCents,
          periodMonth,
          idempotencyKey: `active:${mentorId}:${p.menteeId}:${periodMonth}`,
          basis: now,
          menteeId: p.menteeId,
          menteeAlias: p.menteeAlias,
          paymentId: p.paymentId,
          subscriptionId: p.subscriptionId,
          metadata: { qualifyingWeeks: p.earning!.qualifyingWeeks, prorated: p.earning!.prorated, heldFraction: p.earning!.heldFraction, paymentIds: p.paymentIds },
        });
        if (ok) created++;

        // Retention: active this month + previous (N-1) months for this same pair.
        const months = [periodMonth];
        for (let i = 1; i < config.payouts.retentionConsecutiveMonths; i++) months.unshift(previousMonth(months[0]));
        const prior = await tx.earningEvent.findMany({
          where: { mentorId, menteeId: p.menteeId, type: { in: ["COMPANION_ACTIVE", "GUIDE_ACTIVE"] }, status: { not: "REVERSED" }, periodMonth: { in: months } },
          select: { periodMonth: true },
        });
        const activeSet = new Set(prior.map((e: any) => e.periodMonth));
        // "Already paid" = a retention bonus for this pair that was NOT reversed.
        // A bonus clawed back by a refund can be earned again later; the key
        // includes the month so a re-earned bonus gets its own row, while the
        // same month still can't be paid twice.
        // A PAID bonus that was refunded isn't REVERSED — it has a CLAWBACK row
        // pointing at it instead — so exclude those too.
        const priorBonuses = await tx.earningEvent.findMany({
          where: { mentorId, menteeId: p.menteeId, type: "RETENTION_BONUS", status: { not: "REVERSED" } },
          select: { id: true },
        });
        const clawedBack = priorBonuses.length
          ? new Set(
              (await tx.earningEvent.findMany({ where: { type: "CLAWBACK", reversesEventId: { in: priorBonuses.map((b: any) => b.id) } }, select: { reversesEventId: true } })).map(
                (c: any) => c.reversesEventId
              )
            )
          : new Set<string>();
        const already = priorBonuses.some((b: any) => !clawedBack.has(b.id));
        const bonus = retentionBonusDue(months.map((mm) => activeSet.has(mm)), Boolean(already), config.payouts);
        if (bonus > 0) {
          if (await upsertEvent(tx, { mentorId, type: "RETENTION_BONUS", amountCents: bonus, periodMonth, idempotencyKey: `retention:${mentorId}:${p.menteeId}:${periodMonth}`, basis: now, menteeId: p.menteeId, menteeAlias: p.menteeAlias, paymentId: p.paymentId, subscriptionId: p.subscriptionId, metadata: { paymentIds: p.paymentIds } })) created++;
        }
      }
    });
  }

  // Quality bonus on everything earned this month (including sessions).
  const mentorsWithEarnings = await withRls(SYSTEM, (tx) =>
    tx.earningEvent.groupBy({
      by: ["mentorId"],
      where: { periodMonth, status: { not: "REVERSED" }, type: { in: ["COMPANION_ACTIVE", "GUIDE_ACTIVE", "GUIDE_SESSION", "RETENTION_BONUS"] } },
      _sum: { amountCents: true },
    })
  );
  const lookback = new Date(now.getTime() - config.payouts.qualityIncidentLookbackDays * 86_400_000);
  for (const row of mentorsWithEarnings as any[]) {
    await withRls(SYSTEM, async (tx) => {
      const [ratings, incidents] = await Promise.all([
        tx.mentorRating.findMany({ where: { mentorId: row.mentorId, createdAt: { gte: new Date(now.getTime() - 365 * 86_400_000) } }, select: { score: true } }),
        tx.safetyIncident.count({ where: { mentorId: row.mentorId, status: "SUBSTANTIATED", createdAt: { gte: lookback } } }),
      ]);
      const r = rollingRating(ratings.map((x: any) => x.score));
      const bonus = qualityBonusCents({ monthEarningsCents: row._sum.amountCents ?? 0, ratingAverage: r.average, ratingCount: r.count, substantiatedIncidents: incidents }, config.payouts);
      if (bonus > 0 && (await upsertEvent(tx, { mentorId: row.mentorId, type: "QUALITY_BONUS", amountCents: bonus, periodMonth, idempotencyKey: `quality:${row.mentorId}:${periodMonth}`, basis: now, metadata: { rating: r.average, ratings: r.count } }))) created++;
    });
  }
  return { created };
}

/** Completed Guide sessions → GUIDE_SESSION earnings. */
export async function sessionEarningsJob(now = new Date()): Promise<number> {
  const config = await getMonetizationConfig();
  return withRls(SYSTEM, async (tx) => {
    const sessions = await tx.liveSession.findMany({ where: { status: "COMPLETED", actualMinutes: { gte: config.payouts.guideSessionMinMinutes } } });
    let created = 0;
    for (const s of sessions) {
      const amount = sessionEarningCents(s, config.payouts);
      if (!amount) continue;
      const payment = await tx.subscriptionPayment.findFirst({ where: { subscriptionId: s.subscriptionId, periodStart: { lte: s.startsAt }, periodEnd: { gt: s.startsAt } } });
      const ok = await upsertEvent(tx, {
        mentorId: s.mentorId,
        type: "GUIDE_SESSION",
        amountCents: amount,
        periodMonth: monthKey(s.startsAt),
        idempotencyKey: `session:${s.id}`,
        basis: now,
        menteeId: s.menteeId,
        menteeAlias: aliasFor(s.menteeId),
        paymentId: payment?.id ?? null,
        subscriptionId: s.subscriptionId,
        liveSessionId: s.id,
        metadata: { actualMinutes: s.actualMinutes },
      });
      // A session whose funding payment was already refunded is reversed immediately.
      if (ok && payment && payment.status !== "PAID") {
        await tx.earningEvent.update({ where: { idempotencyKey: `session:${s.id}` }, data: { status: "REVERSED", reason: "Funding payment refunded/disputed" } });
      }
      if (ok) created++;
    }
    return created;
  });
}

/** PENDING → AVAILABLE once the 30-day hold has passed. */
export async function releasePendingJob(now = new Date()): Promise<number> {
  return withRls(SYSTEM, async (tx) => {
    const res = await tx.earningEvent.updateMany({ where: { status: "PENDING", availableAt: { lte: now } }, data: { status: "AVAILABLE" } });
    if (res.count) await writeAuditLogTx(tx, { action: "EARNING_RELEASED", resource: "EarningEvent", metadata: { count: res.count } });
    return res.count;
  });
}

/** Admin manual adjustment (±), reason required. Available immediately. */
export async function adminAdjustment(adminId: string, mentorId: string, amountCents: number, reason: string) {
  if (!Number.isInteger(amountCents) || amountCents === 0 || Math.abs(amountCents) > 100_000) throw Object.assign(new Error("Adjustment must be a non-zero amount up to $1,000."), { status: 400 });
  if (reason.trim().length < 5) throw Object.assign(new Error("A reason is required."), { status: 400 });
  return withRls({ role: "ADMIN", userId: adminId }, async (tx) => {
    const now = new Date();
    const ev = await tx.earningEvent.create({
      data: {
        mentorId,
        type: "ADJUSTMENT",
        amountCents,
        status: "AVAILABLE",
        periodMonth: monthKey(now),
        idempotencyKey: `adjust:${mentorId}:${now.getTime()}:${Math.random().toString(36).slice(2, 8)}`,
        availableAt: now,
        reason: reason.trim().slice(0, 500),
        createdById: adminId,
      },
    });
    await writeAuditLogTx(tx, { userId: adminId, action: "EARNING_ADJUSTMENT", resource: "EarningEvent", resourceId: ev.id, metadata: { mentorId, amountCents, reason } });
    return ev;
  });
}
