import { describe, expect, it } from "vitest";
import { DEFAULT_MONETIZATION_CONFIG } from "../../backend/src/config/monetization";
import {
  activityBuckets,
  applyCaps,
  bucketsOverlapping,
  eligiblePlanByBucket,
  evaluatePair,
  planPayout,
  qualityBonusCents,
  retentionBonusDue,
  sessionEarningCents,
  weekBuckets,
  type MessageLite,
  type PaymentLite,
  type RatePlan,
  type SubLite,
} from "../../backend/src/services/payouts/rules";

const cfg = DEFAULT_MONETIZATION_CONFIG.payouts;
const MONTH = "2026-11"; // 30 days → 5 buckets
const d = (day: number, hour = 12) => new Date(Date.UTC(2026, 10, day, hour));

/** One mentee message + one mentor reply in each listed bucket (bucket i starts on day 7i+1). */
function convo(bucketIdx: number[], opts: { mentorOnly?: boolean; menteeOnly?: boolean } = {}): MessageLite[] {
  return bucketIdx.flatMap((b) => {
    const day = b * 7 + 2;
    const out: MessageLite[] = [];
    if (!opts.mentorOnly) out.push({ at: d(day, 9), fromMentor: false });
    if (!opts.menteeOnly) out.push({ at: d(day, 10), fromMentor: true });
    return out;
  });
}

const plans = (spec: Partial<Record<number, RatePlan | null>>, fill: RatePlan | null = "COMPANION") =>
  new Map([0, 1, 2, 3, 4].map((b) => [b, b in spec ? spec[b]! : fill]));

const allHeld = new Set([0, 1, 2, 3, 4]);

describe("week buckets", () => {
  it("splits a 30-day month into 5 buckets with a short last one", () => {
    const b = weekBuckets("2026-11");
    expect(b).toHaveLength(5);
    expect(b[4].start.toISOString()).toBe("2026-11-29T00:00:00.000Z");
    expect(b[4].end.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("uses exactly 4 buckets for a 28-day February and 5 in a leap year", () => {
    expect(weekBuckets("2026-02")).toHaveLength(4);
    expect(weekBuckets("2028-02")).toHaveLength(5);
  });

  it("maps a match's active span onto buckets", () => {
    const b = weekBuckets(MONTH);
    expect([...bucketsOverlapping(d(10), d(16), b)]).toEqual([1, 2]);
    expect([...bucketsOverlapping(d(1), null, b)]).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("active mentee — never pays per message", () => {
  it("needs both a mentor reply and a mentee message in the same week", () => {
    const b = weekBuckets(MONTH);
    const msgs = [...convo([0], { mentorOnly: true }), ...convo([1], { menteeOnly: true }), ...convo([2])];
    expect([...activityBuckets(msgs, b)]).toEqual([2]);
  });

  it("pays $2.50 for 3 active Companion weeks", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 2, 4]), heldBuckets: allHeld, switched: false, planByBucket: plans({}), mentorLevel: 2 }, cfg);
    expect(r.earning).toMatchObject({ type: "COMPANION_ACTIVE", amountCents: 250, qualifyingWeeks: 3 });
  });

  it("pays nothing for 2 active weeks", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 1]), heldBuckets: allHeld, switched: false, planByBucket: plans({}), mentorLevel: 2 }, cfg);
    expect(r.earning).toBeNull();
    expect(r.reason).toBe("2/3 active weeks");
  });

  it("a flood of mentor messages with no mentee replies earns nothing", () => {
    const spam: MessageLite[] = Array.from({ length: 200 }, (_, i) => ({ at: d(1 + (i % 29)), fromMentor: true }));
    const r = evaluatePair({ periodMonth: MONTH, messages: spam, heldBuckets: allHeld, switched: false, planByBucket: plans({}), mentorLevel: 3 }, cfg);
    expect(r.earning).toBeNull();
  });

  it("a hundred messages in one week still count as one week", () => {
    const burst: MessageLite[] = Array.from({ length: 100 }, (_, i) => ({ at: d(3, i % 24), fromMentor: i % 2 === 0 }));
    const r = evaluatePair({ periodMonth: MONTH, messages: burst, heldBuckets: allHeld, switched: false, planByBucket: plans({}), mentorLevel: 2 }, cfg);
    expect(r.qualifyingWeeks).toBe(1);
    expect(r.earning).toBeNull();
  });

  it("volunteers (Verified Peer) are unpaid", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 1, 2, 3]), heldBuckets: allHeld, switched: false, planByBucket: plans({}), mentorLevel: 1 }, cfg);
    expect(r.earning).toBeNull();
    expect(r.reason).toMatch(/Volunteer/);
  });

  it("trial weeks don't count", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 1, 2, 3]), heldBuckets: allHeld, switched: false, planByBucket: plans({ 0: null, 1: null }), mentorLevel: 2 }, cfg);
    expect(r.qualifyingWeeks).toBe(2);
    expect(r.earning).toBeNull();
  });
});

describe("mid-month changes", () => {
  it("mentor switch: pro-rates required weeks and amount by weeks held", () => {
    // Old mentor held weeks 0-1 (2 of 5) → needs ceil(3 × 0.4) = 2 weeks, earns round(250 × 0.4) = 100¢.
    const oldMentor = evaluatePair({ periodMonth: MONTH, messages: convo([0, 1]), heldBuckets: new Set([0, 1]), switched: true, planByBucket: plans({}), mentorLevel: 2 }, cfg);
    expect(oldMentor.earning).toMatchObject({ amountCents: 100, requiredWeeks: 2, prorated: true });
    // New mentor held weeks 2-4 (3 of 5) → needs 2 weeks, earns 150¢.
    const newMentor = evaluatePair({ periodMonth: MONTH, messages: convo([2, 3]), heldBuckets: new Set([2, 3, 4]), switched: true, planByBucket: plans({}), mentorLevel: 2 }, cfg);
    expect(newMentor.earning).toMatchObject({ amountCents: 150, requiredWeeks: 2 });
  });

  it("mentor switch: activity outside the held weeks doesn't count", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([2, 3, 4]), heldBuckets: new Set([0, 1]), switched: true, planByBucket: plans({}), mentorLevel: 2 }, cfg);
    expect(r.earning).toBeNull();
  });

  it("upgrade to Guide mid-month pays the majority plan (Guide)", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 2, 3]), heldBuckets: allHeld, switched: false, planByBucket: plans({ 0: "COMPANION", 1: "COMPANION", 2: "GUIDE", 3: "GUIDE", 4: "GUIDE" }), mentorLevel: 3 }, cfg);
    expect(r.earning).toMatchObject({ type: "GUIDE_ACTIVE", amountCents: 400 });
  });

  it("downgrade to Companion mid-month pays the majority plan (Companion)", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 2, 3]), heldBuckets: allHeld, switched: false, planByBucket: plans({ 0: "GUIDE", 1: "GUIDE", 2: "COMPANION", 3: "COMPANION", 4: "COMPANION" }), mentorLevel: 3 }, cfg);
    expect(r.earning).toMatchObject({ type: "COMPANION_ACTIVE", amountCents: 250 });
  });

  it("a tie between plans pays the lower (Companion) rate", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 1, 2, 3]), heldBuckets: allHeld, switched: false, planByBucket: plans({ 0: "GUIDE", 1: "GUIDE", 2: "COMPANION", 3: "COMPANION" }), mentorLevel: 3 }, cfg);
    expect(r.earning?.type).toBe("COMPANION_ACTIVE");
  });

  it("a Guide-plan mentee held by a Level 2 mentor pays the Companion rate", () => {
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 1, 2]), heldBuckets: allHeld, switched: false, planByBucket: plans({}, "GUIDE"), mentorLevel: 2 }, cfg);
    expect(r.earning).toMatchObject({ type: "COMPANION_ACTIVE", amountCents: 250 });
  });
});

describe("which weeks are funded", () => {
  const b = weekBuckets(MONTH);
  const stripeSub: SubLite = { id: "s1", planCode: "COMPANION", source: "STRIPE", giftPurchaserUserId: null, currentPeriodStart: d(1), currentPeriodEnd: d(30), endedAt: null };
  const pay = (over: Partial<PaymentLite> = {}): PaymentLite => ({ id: "p1", subscriptionId: "s1", periodStart: new Date(Date.UTC(2026, 9, 20)), periodEnd: new Date(Date.UTC(2026, 10, 20)), status: "PAID", ...over });

  it("paid weeks count; weeks after the paid period (e.g. paused, no invoice) don't", () => {
    const { planByBucket, paymentByBucket } = eligiblePlanByBucket([stripeSub], [pay()], b, "mentor");
    expect([0, 1, 2].map((i) => planByBucket.get(i))).toEqual(["COMPANION", "COMPANION", "COMPANION"]);
    expect([3, 4].map((i) => planByBucket.get(i))).toEqual([null, null]);
    expect(paymentByBucket.get(0)).toBe("p1");
  });

  it("refunded or disputed payments fund nothing", () => {
    for (const status of ["REFUNDED", "DISPUTED"] as const) {
      const { planByBucket } = eligiblePlanByBucket([stripeSub], [pay({ status })], b, "mentor");
      expect([...planByBucket.values()].every((v) => v === null)).toBe(true);
    }
  });

  it("a paused subscription with activity all month only earns if paid weeks reach 3", () => {
    const { planByBucket } = eligiblePlanByBucket([stripeSub], [pay({ periodEnd: d(10) })], b, "mentor");
    const r = evaluatePair({ periodMonth: MONTH, messages: convo([0, 1, 2, 3, 4]), heldBuckets: allHeld, switched: false, planByBucket, mentorLevel: 2 }, cfg);
    expect(r.qualifyingWeeks).toBe(2);
    expect(r.earning).toBeNull();
  });

  it("sponsor and scholarship seats count while live", () => {
    for (const source of ["SPONSOR", "SCHOLARSHIP"] as const) {
      const sub: SubLite = { ...stripeSub, source, currentPeriodStart: d(1), currentPeriodEnd: d(30) };
      const { planByBucket } = eligiblePlanByBucket([sub], [], b, "mentor");
      expect([...planByBucket.values()].every((v) => v === "COMPANION")).toBe(true);
    }
  });

  it("a gift seat bought by this mentor never counts, but counts for other mentors", () => {
    const gift: SubLite = { ...stripeSub, id: "g1", source: "GIFT", giftPurchaserUserId: "mentorA" };
    const payment = pay({ id: "gp", subscriptionId: "g1", periodStart: d(1), periodEnd: d(30) });
    expect([...eligiblePlanByBucket([gift], [payment], b, "mentorA").planByBucket.values()].every((v) => v === null)).toBe(true);
    expect([...eligiblePlanByBucket([gift], [payment], b, "mentorB").planByBucket.values()].every((v) => v === "COMPANION")).toBe(true);
  });

  it("trial (First Steps) never counts", () => {
    const trial: SubLite = { ...stripeSub, planCode: "FIRST_STEPS", source: "SCHOLARSHIP" };
    expect([...eligiblePlanByBucket([trial], [], b, "m").planByBucket.values()].every((v) => v === null)).toBe(true);
  });
});

describe("caps, bonuses, sessions", () => {
  it("caps paid mentees at 15 Companion and 8 Guide (most active first)", () => {
    const companion = Array.from({ length: 17 }, (_, i) => ({ id: `c${i}`, plan: "COMPANION" as const, qualifyingWeeks: 3 + (i % 3) }));
    const guide = Array.from({ length: 10 }, (_, i) => ({ id: `g${i}`, plan: "GUIDE" as const, qualifyingWeeks: 3 }));
    const { paid, overCap } = applyCaps([...companion, ...guide], cfg.caps);
    expect(paid.filter((p) => p.plan === "COMPANION")).toHaveLength(15);
    expect(paid.filter((p) => p.plan === "GUIDE")).toHaveLength(8);
    expect(overCap).toHaveLength(4);
    expect(Math.min(...paid.filter((p) => p.plan === "COMPANION").map((p) => p.qualifyingWeeks))).toBeGreaterThanOrEqual(
      Math.max(...overCap.filter((p) => p.plan === "COMPANION").map((p) => p.qualifyingWeeks))
    );
  });

  it("retention bonus: $5 once after 3 consecutive active months", () => {
    expect(retentionBonusDue([true, true, true], false, cfg)).toBe(500);
    expect(retentionBonusDue([true, false, true], false, cfg)).toBe(0);
    expect(retentionBonusDue([true, true], false, cfg)).toBe(0);
    expect(retentionBonusDue([true, true, true], true, cfg)).toBe(0);
  });

  it("quality bonus: +10% at rating ≥ 4.7 with ≥ 5 ratings and zero substantiated incidents", () => {
    const base = { monthEarningsCents: 5000, ratingAverage: 4.8, ratingCount: 5, substantiatedIncidents: 0 };
    expect(qualityBonusCents(base, cfg)).toBe(500);
    expect(qualityBonusCents({ ...base, ratingCount: 4 }, cfg)).toBe(0);
    expect(qualityBonusCents({ ...base, ratingAverage: 4.69 }, cfg)).toBe(0);
    expect(qualityBonusCents({ ...base, substantiatedIncidents: 1 }, cfg)).toBe(0);
    expect(qualityBonusCents({ ...base, monthEarningsCents: 0 }, cfg)).toBe(0);
  });

  it("Guide session pays $30 only when completed and ≥ 30 minutes", () => {
    expect(sessionEarningCents({ status: "COMPLETED", actualMinutes: 30 }, cfg)).toBe(3000);
    expect(sessionEarningCents({ status: "COMPLETED", actualMinutes: 29 }, cfg)).toBe(0);
    expect(sessionEarningCents({ status: "DISPUTED", actualMinutes: 45 }, cfg)).toBe(0);
    expect(sessionEarningCents({ status: "NO_SHOW_MENTEE", actualMinutes: null }, cfg)).toBe(0);
  });
});

describe("payout planning", () => {
  const base = { mentorId: "m", availableCents: 3000, payoutEligible: true, payoutsPaused: false, donateToPool: false, donatePercent: 100 };

  it("pays the available balance at or above the $25 minimum", () => {
    expect(planPayout(base, cfg.minPayoutCents)).toMatchObject({ status: "PAY", transferCents: 3000, donatedCents: 0 });
    expect(planPayout({ ...base, availableCents: 2500 }, cfg.minPayoutCents).status).toBe("PAY");
  });

  it("rolls over balances under $25", () => {
    expect(planPayout({ ...base, availableCents: 2499 }, cfg.minPayoutCents)).toMatchObject({ status: "SKIP", reason: expect.stringMatching(/rolls over/) });
  });

  it("carries a negative (clawback) balance forward", () => {
    expect(planPayout({ ...base, availableCents: -250 }, cfg.minPayoutCents)).toMatchObject({ status: "SKIP", reason: expect.stringMatching(/Negative/) });
  });

  it("holds payouts while a safety review has them paused", () => {
    expect(planPayout({ ...base, payoutsPaused: true }, cfg.minPayoutCents).status).toBe("SKIP");
  });

  it("won't transfer until the Connect account is eligible", () => {
    expect(planPayout({ ...base, payoutEligible: false }, cfg.minPayoutCents)).toMatchObject({ status: "SKIP", reason: expect.stringMatching(/Stripe/) });
  });

  it("splits a partial donation to the Pay It Forward pool", () => {
    expect(planPayout({ ...base, donateToPool: true, donatePercent: 50 }, cfg.minPayoutCents)).toMatchObject({ status: "PAY", donatedCents: 1500, transferCents: 1500 });
  });

  it("donating 100% needs no Stripe account", () => {
    expect(planPayout({ ...base, payoutEligible: false, donateToPool: true, donatePercent: 100 }, cfg.minPayoutCents)).toMatchObject({ status: "PAY", donatedCents: 3000, transferCents: 0 });
  });
});
