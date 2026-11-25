/**
 * Mentee billing: checkout (choose-your-price, Guide, Journey Pass), gifts,
 * donations, code redemption (gift + sponsor), scholarships, pause/cancel,
 * plan changes and the Graduate → Mentor credit.
 *
 * Controllers authorize the caller; this module does the work, always under
 * an explicit RLS context, and writes an AuditLog row in the same
 * transaction as every state change.
 */

import type Stripe from "stripe";
import { getStripe, FRONTEND_URL } from "../../lib/stripe";
import { prisma } from "../../lib/prisma";
import { withRls, SYSTEM, adminCtx, type Tx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig } from "../../lib/platform-settings";
import { generateCode, normalizeCode, sha256Hex, encryptField, decryptField } from "../../lib/secure-crypto";
import { findActivePrice } from "./catalog";
import { isSubscriptionLive, loadSubscriptions } from "./entitlements";
import { sendNotificationEmail } from "../email.service";

export class BillingError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export function addMonths(date: Date, months: number): Date {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  // Clamp (Jan 31 + 1 month → Feb 28/29, not Mar 3).
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d;
}

export function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthRange(periodMonth: string): { start: Date; end: Date } {
  const [y, m] = periodMonth.split("-").map(Number);
  return { start: new Date(Date.UTC(y, m - 1, 1)), end: new Date(Date.UTC(y, m, 1)) };
}

// ── Stripe customer ───────────────────────────────────────────────────────────

export async function ensureStripeCustomer(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, stripeCustomerId: true } });
  if (!user) throw new BillingError("User not found.", 404);
  if (user.stripeCustomerId) return user.stripeCustomerId;
  const customer = await getStripe().customers.create(
    { email: user.email, metadata: { userId: user.id } },
    { idempotencyKey: `customer-${user.id}` }
  );
  await prisma.user.update({ where: { id: user.id }, data: { stripeCustomerId: customer.id } });
  return customer.id;
}

async function liveStripeSubscription(tx: Tx, userId: string) {
  const subs = await tx.subscription.findMany({
    where: { userId, source: "STRIPE", status: { in: ["ACTIVE", "TRIALING", "PAST_DUE", "PAUSED"] } },
    include: { plan: true, priceOption: true },
    orderBy: { currentPeriodEnd: "desc" },
  });
  return subs[0] ?? null;
}

// ── Checkout ──────────────────────────────────────────────────────────────────

export async function createPlanCheckout(userId: string, lookupKey: string): Promise<{ url: string }> {
  const price = await withRls(SYSTEM, (tx) => findActivePrice(tx, lookupKey));
  if (!price || !price.stripePriceId) throw new BillingError("That price is not available.");
  if (price.kind === "GIFT") throw new BillingError("Use the gift checkout for gift prices.");

  const existing = await withRls(SYSTEM, (tx) => liveStripeSubscription(tx, userId));
  if (existing && price.kind === "SUBSCRIPTION") {
    throw new BillingError("You already have a plan. Use “change plan” to switch.", 409);
  }

  const customer = await ensureStripeCustomer(userId);
  const metadata = { userId, kind: price.kind === "PASS" ? "pass" : "subscription", lookupKey };
  const session = await getStripe().checkout.sessions.create({
    mode: price.kind === "PASS" ? "payment" : "subscription",
    customer,
    client_reference_id: userId,
    line_items: [{ price: price.stripePriceId, quantity: 1 }],
    metadata,
    ...(price.kind === "PASS"
      ? { payment_intent_data: { metadata } }
      : { subscription_data: { metadata } }),
    success_url: `${FRONTEND_URL}/pricing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${FRONTEND_URL}/pricing?canceled=1`,
  });
  if (!session.url) throw new BillingError("Stripe did not return a checkout URL.", 502);
  return { url: session.url };
}

export async function changePlan(userId: string, lookupKey: string, ip?: string): Promise<void> {
  const price = await withRls(SYSTEM, (tx) => findActivePrice(tx, lookupKey));
  if (!price?.stripePriceId || price.kind !== "SUBSCRIPTION") throw new BillingError("That price is not available.");
  const sub = await withRls(SYSTEM, (tx) => liveStripeSubscription(tx, userId));
  if (!sub?.stripeSubscriptionId) throw new BillingError("No active subscription to change.", 404);

  const stripe = getStripe();
  const remote = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
  const itemId = remote.items.data[0]?.id;
  if (!itemId) throw new BillingError("Subscription has no items.", 500);
  await stripe.subscriptions.update(sub.stripeSubscriptionId, {
    items: [{ id: itemId, price: price.stripePriceId }],
    proration_behavior: "create_prorations",
    metadata: { userId, kind: "subscription", lookupKey },
  });
  await withRls(SYSTEM, (tx) =>
    writeAuditLogTx(tx, {
      userId,
      action: "BILLING_PLAN_CHANGE_REQUESTED",
      resource: "Subscription",
      resourceId: sub.id,
      ipAddress: ip,
      beforeState: { lookupKey: sub.priceOption?.lookupKey ?? null },
      afterState: { lookupKey },
    })
  );
}

export async function createGiftCheckout(
  userId: string,
  months: number,
  recipientEmail: string | undefined
): Promise<{ url: string }> {
  const config = await getMonetizationConfig();
  const priceCfg = config.pricing.prices.find((p) => p.kind === "GIFT" && p.months === months);
  if (!priceCfg) throw new BillingError("Gifts are available for 1, 3 or 6 months.");
  const price = await withRls(SYSTEM, (tx) =>
    tx.priceOption.findFirst({ where: { kind: "GIFT", months, active: true }, orderBy: { createdAt: "desc" } })
  );
  if (!price?.stripePriceId) throw new BillingError("Gift prices are not configured yet.", 500);

  const customer = await ensureStripeCustomer(userId);
  const gift = await withRls(SYSTEM, async (tx) => {
    const g = await tx.giftCode.create({
      data: {
        purchaserUserId: userId,
        recipientEmail: recipientEmail?.trim().toLowerCase() || null,
        months,
        amountCents: price.amountCents,
        expiresAt: new Date(Date.now() + config.pricing.gift.codeValidityDays * 86_400_000),
      },
    });
    await writeAuditLogTx(tx, { userId, action: "BILLING_GIFT_CHECKOUT_STARTED", resource: "GiftCode", resourceId: g.id, metadata: { months } });
    return g;
  });

  const metadata = { userId, kind: "gift", giftCodeId: gift.id };
  const session = await getStripe().checkout.sessions.create({
    mode: "payment",
    customer,
    client_reference_id: userId,
    line_items: [{ price: price.stripePriceId, quantity: 1 }],
    metadata,
    payment_intent_data: { metadata },
    success_url: `${FRONTEND_URL}/pricing/gift/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${FRONTEND_URL}/pricing/gift?canceled=1`,
  });
  await withRls(SYSTEM, (tx) => tx.giftCode.update({ where: { id: gift.id }, data: { stripeCheckoutId: session.id } }));
  if (!session.url) throw new BillingError("Stripe did not return a checkout URL.", 502);
  return { url: session.url };
}

export async function createDonationCheckout(userId: string, amountCents: number): Promise<{ url: string }> {
  const config = await getMonetizationConfig();
  const { minCents, maxCents } = config.pricing.donation;
  if (!Number.isInteger(amountCents) || amountCents < minCents || amountCents > maxCents) {
    throw new BillingError(`Donations must be between $${minCents / 100} and $${maxCents / 100}.`);
  }
  const customer = await ensureStripeCustomer(userId);
  const metadata = { userId, kind: "donation" };
  const session = await getStripe().checkout.sessions.create({
    mode: "payment",
    customer,
    client_reference_id: userId,
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: config.pricing.currency,
          unit_amount: amountCents,
          product_data: { name: "Pay It Forward — fund a free month for someone who can't pay" },
        },
      },
    ],
    metadata,
    payment_intent_data: { metadata },
    success_url: `${FRONTEND_URL}/pricing?donated=1`,
    cancel_url: `${FRONTEND_URL}/pricing`,
  });
  if (!session.url) throw new BillingError("Stripe did not return a checkout URL.", 502);
  return { url: session.url };
}

/** Called from the checkout.session.completed webhook for gift purchases. */
export async function issueGiftCode(tx: Tx, giftCodeId: string, paymentIntentId: string | null): Promise<{ code: string; purchaserUserId: string; recipientEmail: string | null; months: number } | null> {
  const gift = await tx.giftCode.findUnique({ where: { id: giftCodeId } });
  if (!gift || gift.status !== "PENDING_PAYMENT") return null; // idempotent
  const code = generateCode("GIFT");
  await tx.giftCode.update({
    where: { id: gift.id },
    data: {
      status: "ISSUED",
      codeHash: sha256Hex(normalizeCode(code)),
      codeCiphertext: encryptField(code),
      codeHint: code.slice(-4),
      stripePaymentIntentId: paymentIntentId,
    },
  });
  await writeAuditLogTx(tx, { userId: gift.purchaserUserId, action: "BILLING_GIFT_ISSUED", resource: "GiftCode", resourceId: gift.id, metadata: { months: gift.months } });
  return { code, purchaserUserId: gift.purchaserUserId, recipientEmail: gift.recipientEmail, months: gift.months };
}

export async function emailGiftCode(info: { code: string; purchaserUserId: string; recipientEmail: string | null; months: number }): Promise<void> {
  const purchaser = await prisma.user.findUnique({ where: { id: info.purchaserUserId }, select: { email: true } });
  const redeemUrl = `${FRONTEND_URL}/redeem?code=${encodeURIComponent(info.code)}`;
  const lines = [
    `Here is a MyAlongside Companion gift for ${info.months} month${info.months > 1 ? "s" : ""}.`,
    `Gift code: ${info.code}`,
    "The person who redeems it stays anonymous — the buyer never sees who used it or anything they talk about.",
  ];
  if (info.recipientEmail) {
    await sendNotificationEmail(info.recipientEmail, "Someone gave you a MyAlongside gift", lines, { label: "Redeem your gift", url: redeemUrl });
  }
  if (purchaser?.email) {
    await sendNotificationEmail(
      purchaser.email,
      "Your MyAlongside gift code",
      [...lines, info.recipientEmail ? `We also emailed it to ${info.recipientEmail}.` : "Share the code or link with the person you're gifting."],
      { label: "Gift link", url: redeemUrl }
    );
  }
}

export async function listMyGifts(userId: string) {
  // User context: RLS restricts to gifts this user bought or redeemed.
  return withRls({ role: "SEEKER", userId }, async (tx) => {
    const gifts = await tx.giftCode.findMany({ where: { purchaserUserId: userId }, orderBy: { createdAt: "desc" } });
    return gifts.map((g: any) => ({
      id: g.id,
      months: g.months,
      status: g.status,
      // The purchaser can always re-view an unredeemed code; never who redeemed it.
      code: g.status === "ISSUED" && g.codeCiphertext ? decryptField(g.codeCiphertext) : null,
      codeHint: g.codeHint,
      recipientEmail: g.recipientEmail,
      redeemed: g.status === "REDEEMED",
      expiresAt: g.expiresAt,
      createdAt: g.createdAt,
    }));
  });
}

// ── Redemption (gift + sponsor codes) ─────────────────────────────────────────

export async function redeemCode(userId: string, rawCode: string, ip?: string): Promise<{ plan: string; months: number; endsAt: Date }> {
  const code = normalizeCode(rawCode);
  if (code.length < 4 || code.length > 64) throw new BillingError("That code is not valid.");
  const now = new Date();

  return withRls(SYSTEM, async (tx) => {
    const subs = await loadSubscriptions(tx, userId);
    if (subs.some((s) => s.source === "STRIPE" && isSubscriptionLive(s, now))) {
      throw new BillingError("You already have a paid plan. Pause or cancel it before redeeming, or pass the code on to someone else.", 409);
    }

    const gift = await tx.giftCode.findUnique({ where: { codeHash: sha256Hex(code) } });
    if (gift) {
      if (gift.status !== "ISSUED" || gift.expiresAt <= now) throw new BillingError("This gift code has already been used or has expired.");
      // Conditional update = no double redemption under concurrency.
      const claimed = await tx.giftCode.updateMany({
        where: { id: gift.id, status: "ISSUED" },
        data: { status: "REDEEMED", redeemedByUserId: userId, redeemedAt: now },
      });
      if (claimed.count !== 1) throw new BillingError("This gift code has already been used.", 409);
      const plan = await tx.plan.findUniqueOrThrow({ where: { code: "COMPANION" } });
      const endsAt = addMonths(now, gift.months);
      const sub = await tx.subscription.create({
        data: {
          userId,
          planId: plan.id,
          status: "ACTIVE",
          source: "GIFT",
          currentPeriodStart: now,
          currentPeriodEnd: endsAt,
          giftCodeId: gift.id,
          giftPurchaserUserId: gift.purchaserUserId,
          allowancePeriodStart: now,
        },
      });
      // The gift's payment funds this seat — linking it lets a refund claw back earnings.
      await tx.subscriptionPayment.create({
        data: {
          subscriptionId: sub.id,
          userId,
          stripePaymentIntentId: gift.stripePaymentIntentId,
          amountCents: gift.amountCents,
          periodStart: now,
          periodEnd: endsAt,
        },
      });
      await writeAuditLogTx(tx, { userId, action: "BILLING_GIFT_REDEEMED", resource: "GiftCode", resourceId: gift.id, ipAddress: ip, afterState: { subscriptionId: sub.id } });
      return { plan: "COMPANION", months: gift.months, endsAt };
    }

    const sponsorCode = await tx.sponsorCode.findUnique({ where: { code }, include: { sponsor: true } });
    if (!sponsorCode || !sponsorCode.active || !sponsorCode.sponsor.active || sponsorCode.expiresAt <= now) {
      throw new BillingError("That code is not valid.");
    }
    const already = await tx.sponsorRedemption.findUnique({ where: { sponsorCodeId_userId: { sponsorCodeId: sponsorCode.id, userId } } });
    if (already) throw new BillingError("You've already used this code.", 409);
    const seat = await tx.sponsorCode.updateMany({
      where: { id: sponsorCode.id, seatsUsed: { lt: sponsorCode.seatCount } },
      data: { seatsUsed: { increment: 1 } },
    });
    if (seat.count !== 1) throw new BillingError("All seats for this code have been used.", 409);
    const plan = await tx.plan.findUniqueOrThrow({ where: { code: sponsorCode.planCode } });
    const redemption = await tx.sponsorRedemption.create({ data: { sponsorCodeId: sponsorCode.id, userId } });
    const endsAt = addMonths(now, sponsorCode.monthsGranted);
    const sub = await tx.subscription.create({
      data: {
        userId,
        planId: plan.id,
        status: "ACTIVE",
        source: "SPONSOR",
        currentPeriodStart: now,
        currentPeriodEnd: endsAt,
        sponsorRedemptionId: redemption.id,
        allowancePeriodStart: now,
      },
    });
    await writeAuditLogTx(tx, { userId, action: "BILLING_SPONSOR_CODE_REDEEMED", resource: "SponsorCode", resourceId: sponsorCode.id, ipAddress: ip, afterState: { subscriptionId: sub.id } });
    return { plan: sponsorCode.planCode, months: sponsorCode.monthsGranted, endsAt };
  });
}

// ── Pay It Forward pool & scholarships ────────────────────────────────────────

export async function poolBalanceCents(tx: Tx): Promise<number> {
  const agg = await tx.scholarshipPoolEntry.aggregate({ _sum: { amountCents: true } });
  return agg._sum.amountCents ?? 0;
}

export async function monthsGiftedInMonth(tx: Tx, now = new Date()): Promise<number> {
  const { start, end } = monthRange(monthKey(now));
  const agg = await tx.scholarshipPoolEntry.aggregate({
    where: { type: "SCHOLARSHIP_GRANT", createdAt: { gte: start, lt: end } },
    _sum: { months: true },
  });
  return agg._sum.months ?? 0;
}

async function grantScholarship(tx: Tx, requestId: string, userId: string, reviewerId: string | null, auto: boolean): Promise<void> {
  const config = await getMonetizationConfig();
  const months = config.pricing.scholarship.monthsPerGrant;
  const cost = config.pricing.companionBaseCents * months;
  const now = new Date();
  const plan = await tx.plan.findUniqueOrThrow({ where: { code: "COMPANION" } });
  await tx.scholarshipRequest.update({
    where: { id: requestId },
    data: { status: "APPROVED", autoApproved: auto, reviewedById: reviewerId, reviewedAt: now },
  });
  await tx.subscription.create({
    data: {
      userId,
      planId: plan.id,
      status: "ACTIVE",
      source: "SCHOLARSHIP",
      currentPeriodStart: now,
      currentPeriodEnd: addMonths(now, months),
      scholarshipRequestId: requestId,
      allowancePeriodStart: now,
    },
  });
  await tx.scholarshipPoolEntry.create({
    data: {
      type: "SCHOLARSHIP_GRANT",
      amountCents: -cost,
      months,
      scholarshipRequestId: requestId,
      idempotencyKey: `grant:${requestId}`,
      createdById: reviewerId,
    },
  });
  await writeAuditLogTx(tx, {
    userId: reviewerId ?? undefined,
    action: auto ? "BILLING_SCHOLARSHIP_AUTO_APPROVED" : "BILLING_SCHOLARSHIP_APPROVED",
    resource: "ScholarshipRequest",
    resourceId: requestId,
    metadata: { months, costCents: cost },
  });
}

export async function requestScholarship(userId: string, reason: string): Promise<{ status: string }> {
  const config = await getMonetizationConfig();
  const trimmed = reason.trim().slice(0, config.pricing.scholarship.maxReasonLength);
  if (trimmed.length < 10) throw new BillingError("Please tell us a little about your situation (a sentence is fine).");

  return withRls(SYSTEM, async (tx) => {
    // Serialize auto-approval so two concurrent requests can't overdraw the pool.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('scholarship_pool'))`;
    const open = await tx.scholarshipRequest.findFirst({ where: { userId, status: "PENDING" } });
    if (open) throw new BillingError("You already have a request waiting for review.", 409);
    const subs = await loadSubscriptions(tx, userId);
    if (subs.some((s) => isSubscriptionLive(s, new Date()))) throw new BillingError("You already have an active plan.", 409);

    const req = await tx.scholarshipRequest.create({ data: { userId, reason: trimmed } });
    await writeAuditLogTx(tx, { userId, action: "BILLING_SCHOLARSHIP_REQUESTED", resource: "ScholarshipRequest", resourceId: req.id });

    const cost = config.pricing.companionBaseCents * config.pricing.scholarship.monthsPerGrant;
    const { start } = monthRange(monthKey(new Date()));
    const [balance, autoThisMonth] = await Promise.all([
      poolBalanceCents(tx),
      tx.scholarshipRequest.count({ where: { autoApproved: true, reviewedAt: { gte: start } } }),
    ]);
    if (balance >= cost && autoThisMonth < config.pricing.scholarship.autoApproveMonthlyCap) {
      await grantScholarship(tx, req.id, userId, null, true);
      return { status: "APPROVED" };
    }
    return { status: "PENDING" };
  });
}

export async function reviewScholarship(
  adminId: string,
  requestId: string,
  decision: "APPROVED" | "DENIED"
): Promise<{ status: "APPROVED" | "DENIED"; reason?: string }> {
  return withRls(adminCtx(adminId), async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('scholarship_pool'))`;
    const req = await tx.scholarshipRequest.findUnique({ where: { id: requestId } });
    if (!req || req.status !== "PENDING") throw new BillingError("Request is not pending.", 409);

    // Same rule as requestScholarship, re-checked at review time: the person
    // may have subscribed or redeemed a code while the request was waiting.
    const alreadyCovered = decision === "APPROVED" && (await loadSubscriptions(tx, req.userId)).some((s) => isSubscriptionLive(s, new Date()));
    if (decision === "DENIED" || alreadyCovered) {
      await tx.scholarshipRequest.update({ where: { id: requestId }, data: { status: "DENIED", reviewedById: adminId, reviewedAt: new Date() } });
      await writeAuditLogTx(tx, {
        userId: adminId,
        action: alreadyCovered ? "BILLING_SCHOLARSHIP_CLOSED_ALREADY_COVERED" : "BILLING_SCHOLARSHIP_DENIED",
        resource: "ScholarshipRequest",
        resourceId: requestId,
      });
      return alreadyCovered
        ? { status: "DENIED" as const, reason: "This person already has an active plan, so the request was closed without using the pool." }
        : { status: "DENIED" as const };
    }
    // Admins may approve even if the pool is short (the ledger goes negative and shows it).
    await grantScholarship(tx, requestId, req.userId, adminId, false);
    return { status: "APPROVED" as const };
  });
}

// ── Pause / cancel / resume ───────────────────────────────────────────────────

export async function pauseSubscription(userId: string, months: number, ip?: string): Promise<{ resumesAt: Date }> {
  const config = await getMonetizationConfig();
  if (!config.pricing.pauseMonthsAllowed.includes(months)) throw new BillingError("You can pause for 1 or 2 months.");
  const sub = await withRls(SYSTEM, (tx) => liveStripeSubscription(tx, userId));
  if (!sub?.stripeSubscriptionId) throw new BillingError("No active subscription to pause.", 404);
  const resumesAt = addMonths(new Date(), months);
  await getStripe().subscriptions.update(sub.stripeSubscriptionId, {
    pause_collection: { behavior: "void", resumes_at: Math.floor(resumesAt.getTime() / 1000) },
  });
  await withRls(SYSTEM, (tx) =>
    writeAuditLogTx(tx, { userId, action: "BILLING_PAUSE_REQUESTED", resource: "Subscription", resourceId: sub.id, ipAddress: ip, metadata: { months, resumesAt: resumesAt.toISOString() } })
  );
  return { resumesAt };
}

export async function resumeSubscription(userId: string, ip?: string): Promise<void> {
  const sub = await withRls(SYSTEM, (tx) => liveStripeSubscription(tx, userId));
  if (!sub?.stripeSubscriptionId) throw new BillingError("No subscription to resume.", 404);
  await getStripe().subscriptions.update(sub.stripeSubscriptionId, { pause_collection: "" as unknown as Stripe.SubscriptionUpdateParams.PauseCollection });
  await withRls(SYSTEM, (tx) => writeAuditLogTx(tx, { userId, action: "BILLING_RESUME_REQUESTED", resource: "Subscription", resourceId: sub.id, ipAddress: ip }));
}

export async function cancelSubscription(userId: string, ip?: string): Promise<{ endsAt: Date }> {
  const sub = await withRls(SYSTEM, (tx) => liveStripeSubscription(tx, userId));
  if (!sub?.stripeSubscriptionId) throw new BillingError("No active subscription to cancel.", 404);
  await getStripe().subscriptions.update(sub.stripeSubscriptionId, { cancel_at_period_end: true, pause_collection: "" as unknown as Stripe.SubscriptionUpdateParams.PauseCollection });
  await withRls(SYSTEM, (tx) => writeAuditLogTx(tx, { userId, action: "BILLING_CANCEL_REQUESTED", resource: "Subscription", resourceId: sub.id, ipAddress: ip }));
  return { endsAt: sub.currentPeriodEnd };
}

// ── Journey completion & Graduate → Mentor credit ─────────────────────────────

export async function completeJourney(userId: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { journeyCompletedAt: new Date() } });
  await withRls(SYSTEM, (tx) => writeAuditLogTx(tx, { userId, action: "BILLING_JOURNEY_COMPLETED", resource: "User", resourceId: userId }));
}

/**
 * Called when a mentor is granted Level 2 (Certified). If they completed a
 * mentee journey first, credit their last paid month (or the flat credit)
 * to their Stripe customer balance. Idempotent.
 */
export async function maybeGrantGraduateCredit(userId: string): Promise<number | null> {
  // 1. In ONE transaction: claim the grant and write a PENDING credit row.
  //    Exactly one concurrent caller wins the claim; and because the claim and
  //    the pending row commit together, a crash can never leave a claimed
  //    grant with nothing to finish.
  const config = await getMonetizationConfig();
  const pending = await withRls(SYSTEM, async (tx) => {
    const claim = await tx.user.updateMany({
      where: { id: userId, journeyCompletedAt: { not: null }, graduateCreditGrantedAt: null },
      data: { graduateCreditGrantedAt: new Date() },
    });
    if (claim.count !== 1) {
      // Already claimed by someone else. Resume only a credit an earlier attempt
      // left PENDING long enough ago that it can't still be in flight — a
      // concurrent caller must not apply the same credit at Stripe twice.
      const existing = await tx.accountCredit.findUnique({ where: { idempotencyKey: graduateCreditKey(userId) } });
      return existing && existing.createdAt < new Date(Date.now() - PENDING_CREDIT_STALE_MS) ? existing : null;
    }
    const lastPaid = await tx.subscriptionPayment.findFirst({ where: { userId, status: "PAID", stripeInvoiceId: { not: null } }, orderBy: { paidAt: "desc" } });
    const row = await tx.accountCredit.create({
      data: {
        userId,
        amountCents: lastPaid?.amountCents ?? config.pricing.graduateCreditCents,
        source: "GRADUATE_CREDIT",
        reason: lastPaid ? "Last paid month refunded as credit" : "Graduate credit",
        status: "PENDING",
        idempotencyKey: graduateCreditKey(userId),
      },
    });
    await writeAuditLogTx(tx, { userId, action: "BILLING_GRADUATE_CREDIT_PENDING", resource: "AccountCredit", resourceId: row.id, metadata: { amountCents: row.amountCents } });
    return row;
  });
  if (!pending || pending.status !== "PENDING") return null;
  // 2. Apply it at Stripe. If this fails, the row stays PENDING and the
  //    nightly job (reconcilePendingCredits) finishes it.
  return completePendingCredit(pending.id);
}

const graduateCreditKey = (userId: string) => `graduate:${userId}`;
/** A PENDING credit younger than this may still be in flight in another request. */
const PENDING_CREDIT_STALE_MS = 10 * 60_000;

/**
 * Apply a PENDING credit at Stripe exactly once. The balance transaction is
 * tagged with the credit's id, so before creating one we look for an existing
 * tagged transaction. That covers a crash after Stripe succeeded, and retries
 * after Stripe's 24-hour idempotency window.
 */
export async function completePendingCredit(creditId: string): Promise<number | null> {
  const config = await getMonetizationConfig();
  const row = await withRls(SYSTEM, (tx) => tx.accountCredit.findUnique({ where: { id: creditId } }));
  if (!row || row.status !== "PENDING") return null;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: row.userId }, select: { stripeCustomerId: true } });
  const customerId = user.stripeCustomerId ?? (await ensureStripeCustomer(row.userId));
  const stripe = getStripe();

  const existing = await stripe.customers.listBalanceTransactions(customerId, { limit: 100 });
  const txn =
    existing.data.find((t) => t.metadata?.accountCreditId === row.id) ??
    (await stripe.customers.createBalanceTransaction(
      customerId,
      {
        amount: -row.amountCents,
        currency: config.pricing.currency,
        description: "Graduate → Mentor credit — thank you for paying it forward",
        metadata: { accountCreditId: row.id },
      },
      { idempotencyKey: `account-credit-${row.id}` }
    ));

  await withRls(SYSTEM, async (tx) => {
    const done = await tx.accountCredit.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "GRANTED", stripeBalanceTxnId: txn.id } });
    if (done.count === 1) {
      await writeAuditLogTx(tx, { userId: row.userId, action: "BILLING_GRADUATE_CREDIT_GRANTED", resource: "AccountCredit", resourceId: row.id, metadata: { amountCents: row.amountCents, stripeBalanceTxnId: txn.id } });
    }
  });
  return row.amountCents;
}

/** Nightly: finish credits left PENDING by a crash or a Stripe outage. */
export async function reconcilePendingCredits(now = new Date()): Promise<{ completed: number; failed: number }> {
  const stale = await withRls(SYSTEM, (tx) =>
    tx.accountCredit.findMany({ where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - PENDING_CREDIT_STALE_MS) } }, select: { id: true } })
  );
  let completed = 0;
  let failed = 0;
  for (const { id } of stale) {
    try {
      if ((await completePendingCredit(id)) !== null) completed++;
    } catch (err) {
      failed++;
      console.error("[credits] could not complete pending credit", id, err);
    }
  }
  return { completed, failed };
}

// ── Mentee-facing billing summary ─────────────────────────────────────────────

export async function getBillingSummary(userId: string) {
  return withRls({ role: "SEEKER", userId }, async (tx) => {
    const subs = await tx.subscription.findMany({
      where: { userId },
      include: { plan: { select: { code: true, name: true } }, priceOption: { select: { label: true, amountCents: true, interval: true } } },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    const credits = await tx.accountCredit.findMany({ where: { userId, status: "GRANTED" }, orderBy: { createdAt: "desc" } });
    const scholarship = await tx.scholarshipRequest.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } });
    return {
      subscriptions: subs.map((s: any) => ({
        id: s.id,
        plan: s.plan.code,
        planName: s.plan.name,
        price: s.priceOption,
        status: s.status,
        source: s.source,
        currentPeriodEnd: s.currentPeriodEnd,
        cancelAtPeriodEnd: s.cancelAtPeriodEnd,
        pausedUntil: s.pausedUntil,
        liveSessionsUsed: s.liveSessionsUsed,
      })),
      credits: credits.map((c: any) => ({ amountCents: c.amountCents, reason: c.reason, createdAt: c.createdAt })),
      scholarship: scholarship ? { status: scholarship.status, createdAt: scholarship.createdAt } : null,
    };
  });
}
