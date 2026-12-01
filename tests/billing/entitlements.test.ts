import { describe, expect, it } from "vitest";
import { DEFAULT_MONETIZATION_CONFIG, type MonetizationConfig } from "../../backend/src/config/monetization";
import { endedTrialSignupRange, LEGACY_ENTITLEMENTS, resolveEntitlements, trialEndsAt, type SubscriptionLike } from "../../backend/src/services/billing/entitlements";
import { mentorIneligibleReason } from "../../backend/src/services/matching/eligibility";
import { deepMerge } from "../../backend/src/lib/platform-settings";

const config = DEFAULT_MONETIZATION_CONFIG;
const now = new Date("2026-11-24T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000);

const sub = (over: Partial<SubscriptionLike> = {}): SubscriptionLike => ({
  id: "s1",
  planCode: "COMPANION",
  status: "ACTIVE",
  source: "STRIPE",
  currentPeriodStart: daysAgo(10),
  currentPeriodEnd: inDays(20),
  pausedUntil: null,
  liveSessionsUsed: 0,
  allowancePeriodStart: daysAgo(10),
  ...over,
});

const resolve = (subscriptions: SubscriptionLike[], createdDaysAgo = 60, cfg: MonetizationConfig = config, pricingV2 = true) =>
  resolveEntitlements({ pricingV2, config: cfg, userCreatedAt: daysAgo(createdDaysAgo), subscriptions, now });

describe("entitlements", () => {
  it("flag off → legacy behavior (chat allowed, no gating) regardless of state", () => {
    const r = resolve([], 400, config, false);
    expect(r.plan).toBe("LEGACY");
    expect(r.entitlements).toEqual(LEGACY_ENTITLEMENTS);
  });

  it("First Steps: free trial for 30 days with no card, Verified Peer or higher", () => {
    const r = resolve([], 5);
    expect(r.plan).toBe("FIRST_STEPS");
    expect(r.entitlements.canChat).toBe(true);
    expect(r.entitlements.canBookLive).toBe(false);
    expect(r.entitlements.minMentorLevel).toBe(1);
  });

  it("after the trial with no plan → no chat", () => {
    const r = resolve([], 31);
    expect(r.plan).toBe("NONE");
    expect(r.entitlements.canChat).toBe(false);
  });

  it("trial anchor gives existing users a fresh 30 days at launch", () => {
    const cfg = deepMerge(config, { pricing: { trialAnchorDate: daysAgo(3).toISOString() } });
    expect(resolve([], 400, cfg).plan).toBe("FIRST_STEPS");
    expect(trialEndsAt(daysAgo(400), cfg).toISOString()).toBe(inDays(27).toISOString());
  });

  it("Companion: chat with Certified+, no live sessions", () => {
    const r = resolve([sub()]);
    expect(r.plan).toBe("COMPANION");
    expect(r.entitlements).toMatchObject({ canChat: true, canBookLive: false, liveSessionsPerMonth: 0, requiresCredentialedMentor: false, minMentorLevel: 2 });
  });

  it("Guide: Credentialed Guide only, 2 live sessions a month, remaining counts down", () => {
    const r = resolve([sub({ planCode: "GUIDE", liveSessionsUsed: 1 })]);
    expect(r.entitlements).toMatchObject({ canBookLive: true, liveSessionsPerMonth: 2, requiresCredentialedMentor: true, minMentorLevel: 3 });
    expect(r.liveSessionsRemaining).toBe(1);
  });

  it("a multi-month sponsored Guide seat shows a fresh allowance each month; Stripe seats wait for their invoice", () => {
    const used = { planCode: "GUIDE" as const, liveSessionsUsed: 2 };
    expect(resolve([sub({ ...used, source: "SPONSOR", allowancePeriodStart: daysAgo(40) })]).liveSessionsRemaining).toBe(2);
    expect(resolve([sub({ ...used, source: "SPONSOR", allowancePeriodStart: daysAgo(10) })]).liveSessionsRemaining).toBe(0);
    expect(resolve([sub({ ...used, source: "STRIPE", allowancePeriodStart: daysAgo(40) })]).liveSessionsRemaining).toBe(0);
  });

  it("Journey Pass and gift/sponsor/scholarship seats grant Companion-level access", () => {
    expect(resolve([sub({ planCode: "JOURNEY_PASS", source: "JOURNEY_PASS" })]).entitlements.canChat).toBe(true);
    for (const source of ["GIFT", "SPONSOR", "SCHOLARSHIP"]) expect(resolve([sub({ source })]).plan).toBe("COMPANION");
  });

  it("paused, expired, canceled or ended subscriptions don't grant access", () => {
    expect(resolve([sub({ pausedUntil: inDays(20) })]).plan).toBe("NONE");
    expect(resolve([sub({ currentPeriodEnd: daysAgo(1) })]).plan).toBe("NONE");
    expect(resolve([sub({ status: "CANCELED" })]).plan).toBe("NONE");
  });

  it("past-due keeps access during Stripe's retry window", () => {
    expect(resolve([sub({ status: "PAST_DUE" })]).entitlements.canChat).toBe(true);
  });

  it("the best live plan wins (Guide over Companion)", () => {
    expect(resolve([sub({ id: "c" }), sub({ id: "g", planCode: "GUIDE" })]).subscriptionId).toBe("g");
  });
});

describe("trial conversion cohort", () => {
  it.each([null, 5, 30, 31, 45, 60, 61, 200])("matches users whose real trial ended in the last 30 days (anchor %s days ago)", (anchorDaysAgo) => {
    const cfg = deepMerge(config, { pricing: { trialAnchorDate: anchorDaysAgo === null ? null : daysAgo(anchorDaysAgo).toISOString() } });
    const range = endedTrialSignupRange(cfg, now);
    for (let d = 0; d <= 400; d++) {
      const createdAt = daysAgo(d);
      const end = trialEndsAt(createdAt, cfg);
      const expected = end >= daysAgo(30) && end < now;
      const actual = range !== null && createdAt < range.lt && (!range.gte || createdAt >= range.gte);
      expect(actual, `signed up ${d} days ago`).toBe(expected);
    }
  });
});

describe("matching by mentor level and caps", () => {
  const caps = config.payouts.caps;
  const plans = config.pricing.plans;
  const mentor = (level: number, over = {}) => ({ level, matchingPaused: false, activeCompanionMentees: 0, activeGuideMentees: 0, ...over });

  it("trial → Verified Peer (L1) or higher", () => {
    expect(mentorIneligibleReason(mentor(0), plans.FIRST_STEPS.entitlements, caps)).toBe("LEVEL_TOO_LOW");
    expect(mentorIneligibleReason(mentor(1), plans.FIRST_STEPS.entitlements, caps)).toBeNull();
  });

  it("Companion → Certified (L2) or higher", () => {
    expect(mentorIneligibleReason(mentor(1), plans.COMPANION.entitlements, caps)).toBe("LEVEL_TOO_LOW");
    expect(mentorIneligibleReason(mentor(2), plans.COMPANION.entitlements, caps)).toBeNull();
    expect(mentorIneligibleReason(mentor(3), plans.COMPANION.entitlements, caps)).toBeNull();
  });

  it("Guide → Credentialed Guide (L3) only", () => {
    expect(mentorIneligibleReason(mentor(2), plans.GUIDE.entitlements, caps)).toBe("LEVEL_TOO_LOW");
    expect(mentorIneligibleReason(mentor(3), plans.GUIDE.entitlements, caps)).toBeNull();
  });

  it("caps: 15 Companion and 8 Guide mentees", () => {
    expect(mentorIneligibleReason(mentor(2, { activeCompanionMentees: 15 }), plans.COMPANION.entitlements, caps)).toBe("AT_CAPACITY");
    expect(mentorIneligibleReason(mentor(3, { activeGuideMentees: 8 }), plans.GUIDE.entitlements, caps)).toBe("AT_CAPACITY");
    expect(mentorIneligibleReason(mentor(3, { activeCompanionMentees: 15, activeGuideMentees: 7 }), plans.GUIDE.entitlements, caps)).toBeNull();
  });

  it("a mentor under safety review is never matched", () => {
    expect(mentorIneligibleReason(mentor(3, { matchingPaused: true }), plans.FIRST_STEPS.entitlements, caps)).toBe("MATCHING_PAUSED");
  });
});

describe("config overrides", () => {
  it("deep-merges admin overrides; arrays and scalars replace", () => {
    const merged = deepMerge(config, { payouts: { companionActiveMenteeCents: 300, caps: { guideMentees: 6 } }, credentialing: { credentialReminderDays: [30] } });
    expect(merged.payouts.companionActiveMenteeCents).toBe(300);
    expect(merged.payouts.caps).toEqual({ companionMentees: 15, guideMentees: 6 });
    expect(merged.credentialing.credentialReminderDays).toEqual([30]);
    expect(config.payouts.companionActiveMenteeCents).toBe(250); // defaults untouched
  });
});
