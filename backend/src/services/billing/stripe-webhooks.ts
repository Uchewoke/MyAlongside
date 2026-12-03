/**
 * Stripe webhook processing for billing.
 *
 * Idempotency: the event id is inserted into ProcessedWebhookEvent inside the
 * SAME transaction as the event's effects. A redelivery (or a concurrent
 * duplicate) hits the primary-key conflict, the transaction rolls back, and
 * we answer 200 "duplicate". A failure rolls back both, so Stripe retries.
 *
 * Remote reads (retrieving a Subscription) happen before the transaction;
 * emails are sent after commit.
 */

import type Stripe from "stripe";
import { Prisma } from "@prisma/client";
import { getStripe } from "../../lib/stripe";
import { withRls, SYSTEM, type Tx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig } from "../../lib/platform-settings";
import { findPriceByStripeId } from "./catalog";
import { addMonths, emailGiftCode, issueGiftCode } from "./billing.service";
import { clawbackForPayment } from "../payouts/clawback";

export type WebhookOutcome = "processed" | "duplicate" | "ignored";

type PostCommit = Array<() => Promise<void>>;

export interface Prefetched {
  subscription?: Stripe.Subscription;
  charge?: Stripe.Charge;
}

export type ExtraHandler = (tx: Tx, event: Stripe.Event, post: PostCommit) => Promise<boolean>;

const extraHandlers: ExtraHandler[] = [];

/** Lets other modules (credentialing identity, Connect) handle their own event types. */
export function registerStripeHandler(handler: ExtraHandler): void {
  extraHandlers.push(handler);
}

const toDate = (unix: number | null | undefined): Date => new Date((unix ?? 0) * 1000);
const idOf = (v: string | { id: string } | null | undefined): string | null => (typeof v === "string" ? v : v?.id ?? null);

export function mapStripeStatus(sub: Pick<Stripe.Subscription, "status" | "pause_collection">): {
  status: "ACTIVE" | "TRIALING" | "PAST_DUE" | "PAUSED" | "CANCELED" | "EXPIRED" | "INCOMPLETE";
  pausedUntil: Date | null;
} {
  if (sub.pause_collection) {
    const resumes = sub.pause_collection.resumes_at;
    return { status: "PAUSED", pausedUntil: resumes ? toDate(resumes) : new Date("9999-12-31T00:00:00Z") };
  }
  const map: Record<string, any> = {
    active: "ACTIVE",
    trialing: "TRIALING",
    past_due: "PAST_DUE",
    unpaid: "PAST_DUE",
    canceled: "CANCELED",
    incomplete: "INCOMPLETE",
    incomplete_expired: "EXPIRED",
    paused: "PAUSED",
  };
  return { status: map[sub.status] ?? "INCOMPLETE", pausedUntil: null };
}

async function resolveUserId(tx: Tx, sub: Stripe.Subscription): Promise<string | null> {
  if (typeof sub.metadata?.userId === "string" && sub.metadata.userId) return sub.metadata.userId;
  const customerId = idOf(sub.customer as any);
  if (!customerId) return null;
  const user = await tx.user.findUnique({ where: { stripeCustomerId: customerId }, select: { id: true } });
  return user?.id ?? null;
}

export async function upsertSubscriptionFromStripe(tx: Tx, sub: Stripe.Subscription, checkoutId?: string | null) {
  const priceId = sub.items.data[0]?.price?.id;
  const price = priceId ? await findPriceByStripeId(tx, priceId) : null;
  if (!price) {
    console.warn(`[stripe] Subscription ${sub.id} uses unknown price ${priceId}; run scripts/stripe-sync.ts`);
    return null;
  }
  const userId = await resolveUserId(tx, sub);
  if (!userId) {
    console.warn(`[stripe] No user for subscription ${sub.id}`);
    return null;
  }
  const { status, pausedUntil } = mapStripeStatus(sub);
  const periodStart = toDate(sub.current_period_start);
  const periodEnd = toDate(sub.current_period_end);
  const existing = await tx.subscription.findUnique({ where: { stripeSubscriptionId: sub.id } });
  const periodRolled = !existing || existing.currentPeriodStart.getTime() !== periodStart.getTime();

  const data = {
    userId,
    planId: price.planId,
    priceOptionId: price.id,
    status,
    source: "STRIPE" as const,
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
    pausedUntil,
    endedAt: sub.ended_at ? toDate(sub.ended_at) : null,
    ...(periodRolled ? { liveSessionsUsed: 0, allowancePeriodStart: periodStart } : {}),
  };
  const saved = existing
    ? await tx.subscription.update({ where: { id: existing.id }, data })
    : await tx.subscription.create({ data: { ...data, stripeSubscriptionId: sub.id, stripeCheckoutId: checkoutId ?? null } });

  if (!existing || existing.status !== saved.status || existing.priceOptionId !== saved.priceOptionId || existing.cancelAtPeriodEnd !== saved.cancelAtPeriodEnd) {
    await writeAuditLogTx(tx, {
      userId,
      action: existing ? "BILLING_SUBSCRIPTION_UPDATED" : "BILLING_SUBSCRIPTION_CREATED",
      resource: "Subscription",
      resourceId: saved.id,
      beforeState: existing ? { status: existing.status, priceOptionId: existing.priceOptionId, cancelAtPeriodEnd: existing.cancelAtPeriodEnd } : null,
      afterState: { status: saved.status, priceOptionId: saved.priceOptionId, cancelAtPeriodEnd: saved.cancelAtPeriodEnd, plan: price.plan.code },
    });
  }
  return saved;
}

async function handleInvoicePaid(tx: Tx, invoice: Stripe.Invoice, prefetched: Prefetched): Promise<void> {
  const stripeSubId = idOf(invoice.subscription as any);
  if (!stripeSubId || !invoice.id) return;
  // $0 invoices (e.g. a legacy Stripe trial) are not a paid month.
  if (!invoice.amount_paid || invoice.amount_paid <= 0) return;

  let sub = await tx.subscription.findUnique({ where: { stripeSubscriptionId: stripeSubId }, include: { plan: true, priceOption: true } });
  if (!sub && prefetched.subscription) {
    await upsertSubscriptionFromStripe(tx, prefetched.subscription);
    sub = await tx.subscription.findUnique({ where: { stripeSubscriptionId: stripeSubId }, include: { plan: true, priceOption: true } });
  }
  if (!sub) return;

  const line = invoice.lines?.data?.[0];
  const periodStart = line?.period?.start ? toDate(line.period.start) : sub.currentPeriodStart;
  const periodEnd = line?.period?.end ? toDate(line.period.end) : sub.currentPeriodEnd;

  const config = await getMonetizationConfig();
  const base = config.pricing.companionBaseCents;
  const isChoosePrice = sub.plan.code === "COMPANION" && sub.priceOption?.interval === "MONTH" && !sub.priceOption.isLegacy;
  const surplus = isChoosePrice ? Math.max(0, Math.min(invoice.amount_paid, sub.priceOption!.amountCents) - base) : 0;

  const payment = await tx.subscriptionPayment.upsert({
    where: { stripeInvoiceId: invoice.id },
    update: {},
    create: {
      subscriptionId: sub.id,
      userId: sub.userId,
      stripeInvoiceId: invoice.id,
      stripeChargeId: idOf(invoice.charge as any),
      stripePaymentIntentId: idOf(invoice.payment_intent as any),
      amountCents: invoice.amount_paid,
      surplusCents: surplus,
      periodStart,
      periodEnd,
      paidAt: invoice.status_transitions?.paid_at ? toDate(invoice.status_transitions.paid_at) : new Date(),
    },
  });

  if (surplus > 0) {
    await tx.scholarshipPoolEntry.upsert({
      where: { idempotencyKey: `surplus:${invoice.id}` },
      update: {},
      create: { type: "PRICE_SURPLUS", amountCents: surplus, paymentId: payment.id, idempotencyKey: `surplus:${invoice.id}`, note: "Choose-your-price surplus" },
    });
  }
  await writeAuditLogTx(tx, { userId: sub.userId, action: "BILLING_INVOICE_PAID", resource: "SubscriptionPayment", resourceId: payment.id, metadata: { amountCents: invoice.amount_paid, surplusCents: surplus } });
}

async function findPaymentForCharge(tx: Tx, charge: Stripe.Charge) {
  const ors: Prisma.SubscriptionPaymentWhereInput[] = [{ stripeChargeId: charge.id }];
  const pi = idOf(charge.payment_intent as any);
  if (pi) ors.push({ stripePaymentIntentId: pi });
  const inv = idOf((charge as any).invoice);
  if (inv) ors.push({ stripeInvoiceId: inv });
  return tx.subscriptionPayment.findFirst({ where: { OR: ors }, include: { subscription: true } });
}

async function handleChargeReversal(tx: Tx, charge: Stripe.Charge, kind: "REFUNDED" | "DISPUTED"): Promise<void> {
  const config = await getMonetizationConfig();
  const pi = idOf(charge.payment_intent as any);
  const fullRefund = kind === "DISPUTED" || charge.refunded === true;

  // Donations: reverse the pool credit.
  if (pi) {
    const donation = await tx.scholarshipPoolEntry.findFirst({ where: { type: "DONATION", paymentId: pi } });
    if (donation && fullRefund) {
      await tx.scholarshipPoolEntry.upsert({
        where: { idempotencyKey: `donation-reversal:${pi}` },
        update: {},
        create: { type: "ADJUSTMENT", amountCents: -donation.amountCents, paymentId: pi, idempotencyKey: `donation-reversal:${pi}`, note: `Donation ${kind.toLowerCase()}` },
      });
    }
    // Unredeemed gifts become unusable.
    const gift = await tx.giftCode.findUnique({ where: { stripePaymentIntentId: pi } });
    if (gift && fullRefund && gift.status === "ISSUED") {
      await tx.giftCode.update({ where: { id: gift.id }, data: { status: "REFUNDED" } });
      await writeAuditLogTx(tx, { action: "BILLING_GIFT_REFUNDED", resource: "GiftCode", resourceId: gift.id });
    }
  }

  const payment = await findPaymentForCharge(tx, charge);
  if (!payment) return;
  if (!fullRefund) {
    // Partial refunds need a human decision on how much to claw back.
    await writeAuditLogTx(tx, { action: "BILLING_PARTIAL_REFUND_NEEDS_REVIEW", resource: "SubscriptionPayment", resourceId: payment.id, metadata: { amountRefunded: charge.amount_refunded } });
    return;
  }
  if (payment.status !== "PAID") return;

  await tx.subscriptionPayment.update({ where: { id: payment.id }, data: { status: kind, refundedAt: new Date() } });
  if (payment.surplusCents > 0) {
    await tx.scholarshipPoolEntry.upsert({
      where: { idempotencyKey: `surplus-reversal:${payment.id}` },
      update: {},
      create: { type: "ADJUSTMENT", amountCents: -payment.surplusCents, paymentId: payment.id, idempotencyKey: `surplus-reversal:${payment.id}`, note: `Surplus ${kind.toLowerCase()}` },
    });
  }
  // A refunded one-time seat (gift / Journey Pass) ends access.
  if (payment.subscription.source === "GIFT" || payment.subscription.source === "JOURNEY_PASS") {
    await tx.subscription.update({ where: { id: payment.subscriptionId }, data: { status: "EXPIRED", endedAt: new Date() } });
  }
  const result = await clawbackForPayment(tx, payment.id, `Mentee payment ${kind.toLowerCase()}`, config.payouts.qualityBonusPercent);
  await writeAuditLogTx(tx, {
    userId: payment.userId,
    action: kind === "REFUNDED" ? "BILLING_PAYMENT_REFUNDED" : "BILLING_PAYMENT_DISPUTED",
    resource: "SubscriptionPayment",
    resourceId: payment.id,
    metadata: { chargeId: charge.id, ...result },
  });
}

async function handleCheckoutCompleted(tx: Tx, session: Stripe.Checkout.Session, prefetched: Prefetched, post: PostCommit): Promise<void> {
  const userId = session.client_reference_id ?? (typeof session.metadata?.userId === "string" ? session.metadata.userId : undefined);
  const customerId = idOf(session.customer as any);

  // Legacy behavior (unchanged): remember the Stripe customer.
  if (userId && customerId) {
    await tx.user.updateMany({ where: { id: userId, stripeCustomerId: null }, data: { stripeCustomerId: customerId } });
  }

  const kind = session.metadata?.kind;
  const pi = idOf(session.payment_intent as any);
  if (!userId || !kind) return;
  if (session.mode === "payment" && session.payment_status !== "paid") return;

  if (kind === "subscription" && prefetched.subscription) {
    await upsertSubscriptionFromStripe(tx, prefetched.subscription, session.id);
    return;
  }

  if (kind === "pass") {
    const existing = await tx.subscription.findUnique({ where: { stripeCheckoutId: session.id } });
    if (existing) return;
    const lookupKey = session.metadata?.lookupKey;
    const price = lookupKey ? await tx.priceOption.findUnique({ where: { lookupKey }, include: { plan: true } }) : null;
    if (!price) return;
    const now = new Date();
    const endsAt = new Date(now.getTime() + (price.durationDays ?? 90) * 86_400_000);
    const sub = await tx.subscription.create({
      data: {
        userId,
        planId: price.planId,
        priceOptionId: price.id,
        status: "ACTIVE",
        source: "JOURNEY_PASS",
        currentPeriodStart: now,
        currentPeriodEnd: endsAt,
        stripeCheckoutId: session.id,
        allowancePeriodStart: now,
      },
    });
    await tx.subscriptionPayment.create({
      data: { subscriptionId: sub.id, userId, stripePaymentIntentId: pi, amountCents: session.amount_total ?? price.amountCents, periodStart: now, periodEnd: endsAt },
    });
    await writeAuditLogTx(tx, { userId, action: "BILLING_JOURNEY_PASS_PURCHASED", resource: "Subscription", resourceId: sub.id });
    return;
  }

  if (kind === "gift" && session.metadata?.giftCodeId) {
    const issued = await issueGiftCode(tx, session.metadata.giftCodeId, pi);
    if (issued) post.push(() => emailGiftCode(issued));
    return;
  }

  if (kind === "donation" && session.amount_total) {
    await tx.scholarshipPoolEntry.upsert({
      where: { idempotencyKey: `donation:${session.id}` },
      update: {},
      create: { type: "DONATION", amountCents: session.amount_total, sourceUserId: userId, paymentId: pi, idempotencyKey: `donation:${session.id}`, note: "One-time donation" },
    });
    await writeAuditLogTx(tx, { userId, action: "BILLING_DONATION_RECEIVED", resource: "ScholarshipPoolEntry", metadata: { amountCents: session.amount_total } });
  }
}

async function prefetch(event: Stripe.Event): Promise<Prefetched> {
  const stripe = getStripe();
  if (event.type === "checkout.session.completed") {
    const s = event.data.object as Stripe.Checkout.Session;
    const subId = idOf(s.subscription as any);
    if (subId) return { subscription: await stripe.subscriptions.retrieve(subId) };
  }
  if (event.type === "invoice.paid") {
    const subId = idOf((event.data.object as Stripe.Invoice).subscription as any);
    if (subId) return { subscription: await stripe.subscriptions.retrieve(subId) };
  }
  if (event.type === "charge.dispute.created") {
    const chargeId = idOf((event.data.object as Stripe.Dispute).charge as any);
    if (chargeId) return { charge: await stripe.charges.retrieve(chargeId) };
  }
  // Stripe doesn't guarantee delivery order, and a failed event is retried
  // later. Never trust the event's snapshot for subscription state: fetch the
  // subscription as it is NOW, so a stale event can't roll a plan back.
  if (event.type.startsWith("customer.subscription.")) {
    return { subscription: await retrieveCurrent(stripe, (event.data.object as Stripe.Subscription).id, event.data.object as Stripe.Subscription) };
  }
  if (event.type === "invoice.payment_failed") {
    const subId = idOf((event.data.object as Stripe.Invoice).subscription as any);
    if (subId) return { subscription: await retrieveCurrent(stripe, subId, null) };
  }
  return {};
}

/** Current subscription from Stripe; falls back to the event copy only if Stripe no longer has it. */
async function retrieveCurrent(stripe: Stripe, id: string, fallback: Stripe.Subscription | null): Promise<Stripe.Subscription | undefined> {
  try {
    return await stripe.subscriptions.retrieve(id);
  } catch (err) {
    if ((err as { code?: string }).code === "resource_missing") return fallback ?? undefined;
    throw err; // transient: fail the webhook so Stripe retries
  }
}

export async function processStripeEvent(event: Stripe.Event, provider = "stripe"): Promise<WebhookOutcome> {
  const seen = await withRls(SYSTEM, (tx) => tx.processedWebhookEvent.findUnique({ where: { id: event.id } }));
  if (seen) return "duplicate";

  const prefetched = await prefetch(event);
  const post: PostCommit = [];
  let handled = true;

  try {
    await withRls(SYSTEM, async (tx) => {
      await tx.processedWebhookEvent.create({ data: { id: event.id, provider, type: event.type } });
      switch (event.type) {
        case "checkout.session.completed":
          await handleCheckoutCompleted(tx, event.data.object as Stripe.Checkout.Session, prefetched, post);
          break;
        case "customer.subscription.created":
        case "customer.subscription.updated":
        case "customer.subscription.deleted":
          // The freshly fetched state, not the (possibly stale) event snapshot.
          if (prefetched.subscription) await upsertSubscriptionFromStripe(tx, prefetched.subscription);
          break;
        case "invoice.paid":
          await handleInvoicePaid(tx, event.data.object as Stripe.Invoice, prefetched);
          break;
        case "invoice.payment_failed": {
          const inv = event.data.object as Stripe.Invoice;
          const subId = idOf(inv.subscription as any);
          const sub = subId ? await tx.subscription.findUnique({ where: { stripeSubscriptionId: subId } }) : null;
          if (sub) {
            // Status comes from Stripe's current view (PAST_DUE if still unpaid),
            // so a late failure event can't override a payment that already succeeded.
            if (prefetched.subscription) await upsertSubscriptionFromStripe(tx, prefetched.subscription);
            await writeAuditLogTx(tx, { userId: sub.userId, action: "BILLING_PAYMENT_FAILED", resource: "Subscription", resourceId: sub.id, metadata: { invoiceId: inv.id } });
          }
          break;
        }
        case "charge.refunded":
          await handleChargeReversal(tx, event.data.object as Stripe.Charge, "REFUNDED");
          break;
        case "charge.dispute.created":
          if (prefetched.charge) await handleChargeReversal(tx, prefetched.charge, "DISPUTED");
          break;
        default: {
          let any = false;
          for (const h of extraHandlers) any = (await h(tx, event, post)) || any;
          handled = any;
        }
      }
    }, { timeoutMs: 30_000 });
  } catch (err) {
    // A concurrent delivery of the same event committed first: our insert of
    // the event id conflicted and everything rolled back. Confirm and skip.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const committed = await withRls(SYSTEM, (tx) => tx.processedWebhookEvent.findUnique({ where: { id: event.id } }));
      if (committed) return "duplicate";
    }
    throw err;
  }

  for (const fn of post) {
    await fn().catch((e) => console.error("[stripe] post-commit action failed:", e));
  }
  return handled ? "processed" : "ignored";
}

export { addMonths };
