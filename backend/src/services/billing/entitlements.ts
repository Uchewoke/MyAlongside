/**
 * Plan entitlements. The paywall checks these capabilities instead of a
 * single "isPaid" boolean.
 *
 * `resolveEntitlements` is pure (unit-tested); `getUserEntitlements` loads
 * the user's state and applies it. With `pricing_v2` OFF, everyone gets the
 * legacy (ungated) entitlements — current behavior unchanged.
 */

import type { MonetizationConfig, PlanCode, PlanEntitlements } from "../../config/monetization";
import { getMonetizationConfig, isFeatureEnabled } from "../../lib/platform-settings";
import { addMonths } from "../../lib/dates";
import { prisma } from "../../lib/prisma";
import { withRls, SYSTEM, type Tx } from "../../lib/rls";

export const LEGACY_ENTITLEMENTS: PlanEntitlements = {
  canChat: true,
  canBookLive: false,
  liveSessionsPerMonth: 0,
  requiresCredentialedMentor: false,
  minMentorLevel: 0,
  canSwitchMentor: true,
  canStayAnonymous: true,
};

export const NO_ACCESS: PlanEntitlements = {
  canChat: false,
  canBookLive: false,
  liveSessionsPerMonth: 0,
  requiresCredentialedMentor: false,
  minMentorLevel: 1,
  canSwitchMentor: false,
  canStayAnonymous: true,
};

export interface SubscriptionLike {
  id: string;
  planCode: PlanCode;
  status: string;
  source: string;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  pausedUntil?: Date | null;
  liveSessionsUsed: number;
  allowancePeriodStart: Date;
}

export interface EntitlementResult {
  plan: PlanCode | "NONE" | "LEGACY";
  entitlements: PlanEntitlements;
  subscriptionId: string | null;
  trialEndsAt: Date | null;
  liveSessionsRemaining: number;
  reason: string;
}

/** Statuses that grant access while inside the period. PAST_DUE keeps access during Stripe's dunning window. */
const ACCESS_STATUSES = new Set(["ACTIVE", "TRIALING", "PAST_DUE"]);

const PLAN_RANK: Record<PlanCode, number> = { FIRST_STEPS: 0, COMPANION: 1, JOURNEY_PASS: 1, GUIDE: 2 };

export function trialEndsAt(userCreatedAt: Date, config: MonetizationConfig): Date {
  const anchor = config.pricing.trialAnchorDate ? new Date(config.pricing.trialAnchorDate) : null;
  const start = anchor && anchor > userCreatedAt ? anchor : userCreatedAt;
  return new Date(start.getTime() + config.pricing.trialDays * 86_400_000);
}

/**
 * Signup dates whose trial (per trialEndsAt, including the launch anchor)
 * ended in the `windowDays` before `now`. Null when no trial could have.
 */
export function endedTrialSignupRange(config: MonetizationConfig, now: Date, windowDays = 30): { gte?: Date; lt: Date } | null {
  const startedBefore = new Date(now.getTime() - config.pricing.trialDays * 86_400_000);
  const startedFrom = new Date(startedBefore.getTime() - windowDays * 86_400_000);
  const anchor = config.pricing.trialAnchorDate ? new Date(config.pricing.trialAnchorDate) : null;
  // Everyone who signed up before the anchor started their trial on it.
  if (anchor && anchor >= startedBefore) return null;
  if (anchor && anchor >= startedFrom) return { lt: startedBefore };
  return { gte: startedFrom, lt: startedBefore };
}

export function isSubscriptionLive(sub: SubscriptionLike, now: Date): boolean {
  if (!ACCESS_STATUSES.has(sub.status)) return false;
  if (sub.currentPeriodEnd <= now) return false;
  if (sub.pausedUntil && sub.pausedUntil > now) return false;
  return true;
}

/**
 * Non-Stripe seats get a new live-session allowance every month. (Stripe seats
 * reset on their invoice instead.) Booking saves the reset; reads must apply
 * the same rule so the remaining count isn't last month's.
 */
export function allowanceResetDue(sub: { source: string; allowancePeriodStart: Date }, now: Date): boolean {
  return sub.source !== "STRIPE" && now >= addMonths(sub.allowancePeriodStart, 1);
}

/** Pick the best live subscription (Guide beats Companion beats nothing). */
export function pickBestSubscription(subs: SubscriptionLike[], now: Date): SubscriptionLike | null {
  const live = subs.filter((s) => isSubscriptionLive(s, now));
  live.sort((a, b) => PLAN_RANK[b.planCode] - PLAN_RANK[a.planCode] || b.currentPeriodEnd.getTime() - a.currentPeriodEnd.getTime());
  return live[0] ?? null;
}

export function resolveEntitlements(input: {
  pricingV2: boolean;
  config: MonetizationConfig;
  userCreatedAt: Date;
  subscriptions: SubscriptionLike[];
  now?: Date;
}): EntitlementResult {
  const now = input.now ?? new Date();
  if (!input.pricingV2) {
    return { plan: "LEGACY", entitlements: LEGACY_ENTITLEMENTS, subscriptionId: null, trialEndsAt: null, liveSessionsRemaining: 0, reason: "pricing_v2 disabled" };
  }

  const best = pickBestSubscription(input.subscriptions, now);
  if (best) {
    const entitlements = input.config.pricing.plans[best.planCode].entitlements;
    const used = allowanceResetDue(best, now) ? 0 : best.liveSessionsUsed;
    return {
      plan: best.planCode,
      entitlements,
      subscriptionId: best.id,
      trialEndsAt: null,
      liveSessionsRemaining: Math.max(0, entitlements.liveSessionsPerMonth - used),
      reason: `subscription ${best.source.toLowerCase()}`,
    };
  }

  const trialEnd = trialEndsAt(input.userCreatedAt, input.config);
  if (now < trialEnd) {
    return {
      plan: "FIRST_STEPS",
      entitlements: input.config.pricing.plans.FIRST_STEPS.entitlements,
      subscriptionId: null,
      trialEndsAt: trialEnd,
      liveSessionsRemaining: 0,
      reason: "free trial",
    };
  }

  return { plan: "NONE", entitlements: NO_ACCESS, subscriptionId: null, trialEndsAt: trialEnd, liveSessionsRemaining: 0, reason: "trial ended" };
}

export async function loadSubscriptions(tx: Tx, userId: string): Promise<SubscriptionLike[]> {
  const rows = await tx.subscription.findMany({
    where: { userId, status: { in: ["ACTIVE", "TRIALING", "PAST_DUE", "PAUSED"] } },
    include: { plan: { select: { code: true } } },
  });
  return rows.map((r: any) => ({
    id: r.id,
    planCode: r.plan.code,
    status: r.status,
    source: r.source,
    currentPeriodStart: r.currentPeriodStart,
    currentPeriodEnd: r.currentPeriodEnd,
    pausedUntil: r.pausedUntil,
    liveSessionsUsed: r.liveSessionsUsed,
    allowancePeriodStart: r.allowancePeriodStart,
  }));
}

export async function getUserEntitlements(userId: string): Promise<EntitlementResult> {
  const pricingV2 = await isFeatureEnabled("pricing_v2");
  if (!pricingV2) {
    return resolveEntitlements({ pricingV2: false, config: {} as MonetizationConfig, userCreatedAt: new Date(), subscriptions: [] });
  }
  const [config, user] = await Promise.all([
    getMonetizationConfig(),
    prisma.user.findUnique({ where: { id: userId }, select: { createdAt: true, role: true } }),
  ]);
  if (!user) throw new Error("User not found");
  // Mentors and admins chat as part of their role, not a plan.
  if (user.role !== "SEEKER") {
    return { plan: "LEGACY", entitlements: LEGACY_ENTITLEMENTS, subscriptionId: null, trialEndsAt: null, liveSessionsRemaining: 0, reason: `role ${user.role}` };
  }
  const subscriptions = await withRls(SYSTEM, (tx) => loadSubscriptions(tx, userId));
  return resolveEntitlements({ pricingV2: true, config, userCreatedAt: user.createdAt, subscriptions });
}
