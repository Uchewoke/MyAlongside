/**
 * Mentor pay rules — pure functions, no I/O. "Earn for showing up, not for
 * message volume": nothing here ever counts messages beyond "did both sides
 * show up this week".
 *
 * Weeks: a calendar month (UTC) is split into fixed buckets — days 1–7,
 * 8–14, 15–21, 22–28, 29–end (4 buckets in a 28-day February).
 *
 * Active mentee (per mentor, per month): the mentee was on an eligible plan
 * (paid, scholarship, sponsor, or a gift NOT bought by this mentor; never
 * trial) and there were ≥ activeMinWeeks distinct buckets with at least one
 * mentor reply AND at least one mentee message.
 *
 * Mentor switch mid-month: each mentor is judged only on the buckets they
 * held the mentee; the weeks required and the amount are pro-rated by
 * buckets held / buckets in month.
 *
 * Plan change mid-month: the rate is the plan held in the majority of the
 * qualifying buckets; a tie pays the lower (Companion) rate.
 */

import type { MonetizationConfig } from "../../config/monetization";

export type PayoutConfig = MonetizationConfig["payouts"];
export type RatePlan = "COMPANION" | "GUIDE";

export interface WeekBucket {
  index: number;
  start: Date;
  end: Date; // exclusive
}

export function weekBuckets(periodMonth: string): WeekBucket[] {
  const [y, m] = periodMonth.split("-").map(Number);
  const monthStart = Date.UTC(y, m - 1, 1);
  const monthEnd = Date.UTC(y, m, 1);
  const buckets: WeekBucket[] = [];
  for (let i = 0; i < 5; i++) {
    const start = monthStart + i * 7 * 86_400_000;
    if (start >= monthEnd) break;
    const end = i === 4 ? monthEnd : Math.min(start + 7 * 86_400_000, monthEnd);
    buckets.push({ index: i, start: new Date(start), end: new Date(end) });
  }
  // A 29-30-31 day month leaves a short 5th bucket; a 28-day month has exactly 4.
  return buckets;
}

export function bucketOf(at: Date, buckets: WeekBucket[]): number | null {
  const t = at.getTime();
  const b = buckets.find((x) => t >= x.start.getTime() && t < x.end.getTime());
  return b ? b.index : null;
}

/** Buckets overlapped by [from, to). `to` null = still ongoing. */
export function bucketsOverlapping(from: Date, to: Date | null, buckets: WeekBucket[]): Set<number> {
  const out = new Set<number>();
  const f = from.getTime();
  const t = to ? to.getTime() : Number.POSITIVE_INFINITY;
  for (const b of buckets) if (f < b.end.getTime() && t > b.start.getTime()) out.add(b.index);
  return out;
}

export interface MessageLite {
  at: Date;
  fromMentor: boolean;
}

/** Buckets in which both the mentor replied and the mentee wrote. */
export function activityBuckets(messages: MessageLite[], buckets: WeekBucket[]): Set<number> {
  const mentor = new Set<number>();
  const mentee = new Set<number>();
  for (const msg of messages) {
    const b = bucketOf(msg.at, buckets);
    if (b === null) continue;
    (msg.fromMentor ? mentor : mentee).add(b);
  }
  return new Set([...mentor].filter((b) => mentee.has(b)));
}

export interface PairMonthInput {
  periodMonth: string;
  messages: MessageLite[];
  /** Buckets in which this mentor held the mentee (match active). */
  heldBuckets: Set<number>;
  /** True when the mentee had more than one mentor this month. */
  switched: boolean;
  /** Eligible plan per bucket; missing/null = not eligible (trial, unpaid, paused, mentor-bought gift). */
  planByBucket: Map<number, RatePlan | null>;
  /** Mentor's level now; Guide rate requires level 3. */
  mentorLevel: number;
}

export interface PairEarning {
  type: "COMPANION_ACTIVE" | "GUIDE_ACTIVE";
  amountCents: number;
  plan: RatePlan;
  qualifyingWeeks: number;
  requiredWeeks: number;
  prorated: boolean;
  heldFraction: number;
}

export interface PairEvaluation {
  earning: PairEarning | null;
  qualifyingWeeks: number;
  /** Bucket indexes that counted (held, active both ways, on an eligible plan). */
  qualifyingBuckets: number[];
  requiredWeeks: number;
  reason: string;
}

export function evaluatePair(input: PairMonthInput, cfg: PayoutConfig): PairEvaluation {
  const buckets = weekBuckets(input.periodMonth);
  const total = buckets.length;
  const active = activityBuckets(input.messages, buckets);
  const qualifying = [...input.heldBuckets].filter((b) => active.has(b) && input.planByBucket.get(b));
  const heldFraction = Math.min(1, input.heldBuckets.size / total);
  const requiredWeeks = input.switched ? Math.max(1, Math.ceil(cfg.activeMinWeeks * heldFraction)) : cfg.activeMinWeeks;

  if (input.mentorLevel < 2) return { earning: null, qualifyingWeeks: qualifying.length, qualifyingBuckets: qualifying, requiredWeeks, reason: "Volunteer level (unpaid)" };
  if (qualifying.length < requiredWeeks) {
    return { earning: null, qualifyingWeeks: qualifying.length, qualifyingBuckets: qualifying, requiredWeeks, reason: `${qualifying.length}/${requiredWeeks} active weeks` };
  }

  const guideWeeks = qualifying.filter((b) => input.planByBucket.get(b) === "GUIDE").length;
  const companionWeeks = qualifying.length - guideWeeks;
  let plan: RatePlan = guideWeeks > companionWeeks ? "GUIDE" : "COMPANION";
  if (plan === "GUIDE" && input.mentorLevel < 3) plan = "COMPANION";

  const rate = plan === "GUIDE" ? cfg.guideActiveMenteeCents : cfg.companionActiveMenteeCents;
  const amountCents = input.switched ? Math.round(rate * heldFraction) : rate;
  return {
    earning: {
      type: plan === "GUIDE" ? "GUIDE_ACTIVE" : "COMPANION_ACTIVE",
      amountCents,
      plan,
      qualifyingWeeks: qualifying.length,
      requiredWeeks,
      prorated: input.switched,
      heldFraction,
    },
    qualifyingWeeks: qualifying.length,
    qualifyingBuckets: qualifying,
    requiredWeeks,
    reason: "active",
  };
}

/**
 * Caps (15 Companion / 8 Guide). Matching enforces caps up front; this is the
 * backstop: only the top N per plan (most active weeks first) are paid.
 */
export function applyCaps<T extends { plan: RatePlan; qualifyingWeeks: number }>(earnings: T[], caps: PayoutConfig["caps"]): { paid: T[]; overCap: T[] } {
  const sorted = [...earnings].sort((a, b) => b.qualifyingWeeks - a.qualifyingWeeks);
  const paid: T[] = [];
  const overCap: T[] = [];
  let c = 0;
  let g = 0;
  for (const e of sorted) {
    if (e.plan === "GUIDE" ? g++ < caps.guideMentees : c++ < caps.companionMentees) paid.push(e);
    else overCap.push(e);
  }
  return { paid, overCap };
}

/** Retention bonus: active this month and the previous (N-1) consecutive months, once per pair. */
export function retentionBonusDue(activeMonthsEndingNow: boolean[], alreadyPaid: boolean, cfg: PayoutConfig): number {
  if (alreadyPaid) return 0;
  const n = cfg.retentionConsecutiveMonths;
  if (activeMonthsEndingNow.length < n) return 0;
  return activeMonthsEndingNow.slice(-n).every(Boolean) ? cfg.retentionBonusCents : 0;
}

export interface QualityInput {
  /** Sum of this month's base earnings (active mentees + sessions + retention), not including bonuses being computed. */
  monthEarningsCents: number;
  ratingAverage: number | null;
  ratingCount: number;
  substantiatedIncidents: number;
}

export function qualityBonusCents(q: QualityInput, cfg: PayoutConfig): number {
  if (q.monthEarningsCents <= 0) return 0;
  if (q.substantiatedIncidents > 0) return 0;
  if (q.ratingCount < cfg.qualityMinRatings || (q.ratingAverage ?? 0) < cfg.qualityMinRating) return 0;
  return Math.round((q.monthEarningsCents * cfg.qualityBonusPercent) / 100);
}

export function sessionEarningCents(session: { status: string; actualMinutes: number | null }, cfg: PayoutConfig): number {
  if (session.status !== "COMPLETED") return 0;
  if ((session.actualMinutes ?? 0) < cfg.guideSessionMinMinutes) return 0;
  return cfg.guideSessionCents;
}

export function availableAt(basis: Date, cfg: PayoutConfig): Date {
  return new Date(basis.getTime() + cfg.pendingDays * 86_400_000);
}

// ── Payout planning ───────────────────────────────────────────────────────────

export interface MentorBalance {
  mentorId: string;
  availableCents: number; // net of clawbacks/adjustments
  payoutEligible: boolean;
  payoutsPaused: boolean;
  donateToPool: boolean;
  donatePercent: number;
}

export interface PlannedPayout {
  mentorId: string;
  grossCents: number;
  donatedCents: number;
  transferCents: number;
  status: "PAY" | "SKIP";
  reason?: string;
}

export function planPayout(b: MentorBalance, minPayoutCents: number): PlannedPayout {
  const base = { mentorId: b.mentorId, grossCents: b.availableCents, donatedCents: 0, transferCents: 0 };
  if (b.payoutsPaused) return { ...base, status: "SKIP", reason: "Payouts paused (safety review)" };
  if (b.availableCents < minPayoutCents) {
    return { ...base, status: "SKIP", reason: b.availableCents < 0 ? "Negative balance (clawback) carried forward" : "Below minimum; rolls over" };
  }
  const pct = b.donateToPool ? Math.min(100, Math.max(0, b.donatePercent)) : 0;
  const donated = Math.round((b.availableCents * pct) / 100);
  const transfer = b.availableCents - donated;
  // Donating everything needs no Stripe account.
  if (transfer > 0 && !b.payoutEligible) return { ...base, status: "SKIP", reason: "Stripe payout account not ready" };
  return { ...base, donatedCents: donated, transferCents: transfer, status: "PAY" };
}

/** Stable, anonymous label for a mentee in a mentor's earnings breakdown. */
export function menteeAlias(menteeId: string, hash: (s: string) => string): string {
  return `Mentee #${hash(menteeId).slice(0, 5).toUpperCase()}`;
}

// ── Plan eligibility per week ─────────────────────────────────────────────────

export interface SubLite {
  id: string;
  planCode: "FIRST_STEPS" | "COMPANION" | "GUIDE" | "JOURNEY_PASS";
  source: "STRIPE" | "JOURNEY_PASS" | "GIFT" | "SPONSOR" | "SCHOLARSHIP";
  giftPurchaserUserId: string | null;
  currentPeriodStart: Date;
  currentPeriodEnd: Date;
  endedAt: Date | null;
}

export interface PaymentLite {
  id: string;
  subscriptionId: string;
  periodStart: Date;
  periodEnd: Date;
  status: "PAID" | "REFUNDED" | "DISPUTED";
}

/**
 * For each week bucket: which rate plan (if any) made the mentee countable
 * for `mentorId`, and which payment funded it (for clawbacks).
 *  - Paid sources (Stripe, Journey Pass, gift) count only in weeks covered by
 *    a PAID (not refunded/disputed) payment — so trial, unpaid and paused
 *    weeks never count.
 *  - Sponsor and scholarship seats count while the seat is live.
 *  - A gift bought by this same mentor never counts.
 */
export function eligiblePlanByBucket(
  subs: SubLite[],
  payments: PaymentLite[],
  buckets: WeekBucket[],
  mentorId: string
): { planByBucket: Map<number, RatePlan | null>; paymentByBucket: Map<number, string | null>; subscriptionByBucket: Map<number, string> } {
  const planByBucket = new Map<number, RatePlan | null>();
  const paymentByBucket = new Map<number, string | null>();
  const subscriptionByBucket = new Map<number, string>();
  const overlaps = (s: Date, e: Date, b: WeekBucket) => s.getTime() < b.end.getTime() && e.getTime() > b.start.getTime();

  for (const b of buckets) {
    let best: { plan: RatePlan; paymentId: string | null; subId: string } | null = null;
    for (const sub of subs) {
      if (sub.planCode === "FIRST_STEPS") continue;
      if (sub.source === "GIFT" && sub.giftPurchaserUserId === mentorId) continue;
      const plan: RatePlan = sub.planCode === "GUIDE" ? "GUIDE" : "COMPANION";
      let paymentId: string | null = null;
      if (sub.source === "SPONSOR" || sub.source === "SCHOLARSHIP") {
        if (!overlaps(sub.currentPeriodStart, sub.endedAt ?? sub.currentPeriodEnd, b)) continue;
      } else {
        const pay = payments.find((p) => p.subscriptionId === sub.id && p.status === "PAID" && overlaps(p.periodStart, p.periodEnd, b));
        if (!pay) continue;
        paymentId = pay.id;
      }
      if (!best || (best.plan === "COMPANION" && plan === "GUIDE")) best = { plan, paymentId, subId: sub.id };
    }
    planByBucket.set(b.index, best?.plan ?? null);
    paymentByBucket.set(b.index, best?.paymentId ?? null);
    if (best) subscriptionByBucket.set(b.index, best.subId);
  }
  return { planByBucket, paymentByBucket, subscriptionByBucket };
}
