import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ flags: {} as Record<string, boolean> }));

vi.mock("../../backend/src/lib/prisma", () => ({ prisma: {} }));
vi.mock("../../backend/src/lib/platform-settings", async () => {
  const { DEFAULT_MONETIZATION_CONFIG } = await import("../../backend/src/config/monetization");
  return {
    isFeatureEnabled: async (f: string) => Boolean(h.flags[f]),
    getMonetizationConfig: async () => DEFAULT_MONETIZATION_CONFIG,
  };
});

import { LEGACY_ENTITLEMENTS } from "../../backend/src/services/billing/entitlements";
import { matchingPolicyFor, mentorIneligibleReason } from "../../backend/src/services/matching/eligibility";

beforeEach(() => {
  h.flags = {};
});

describe("when matching rules are enforced", () => {
  it.each([
    [false, false, false],
    [true, false, false],
    [false, true, true], // first rollout stage: safety pauses and caps must already apply
    [true, true, true],
  ])("pricing_v2=%s credentialing_v2=%s → enforced=%s", async (pricing, credentialing, enforced) => {
    h.flags = { pricing_v2: pricing, credentialing_v2: credentialing };
    expect((await matchingPolicyFor(LEGACY_ENTITLEMENTS)).enforced).toBe(enforced);
  });

  it("before pricing_v2, pauses and caps apply but mentor level doesn't", async () => {
    h.flags = { credentialing_v2: true };
    const { config } = await matchingPolicyFor(LEGACY_ENTITLEMENTS);
    const caps = config.payouts.caps;
    const mentor = { level: 0, matchingPaused: false, activeCompanionMentees: 0, activeGuideMentees: 0 };
    expect(mentorIneligibleReason(mentor, LEGACY_ENTITLEMENTS, caps)).toBeNull();
    expect(mentorIneligibleReason({ ...mentor, matchingPaused: true }, LEGACY_ENTITLEMENTS, caps)).toBe("MATCHING_PAUSED");
    expect(mentorIneligibleReason({ ...mentor, activeCompanionMentees: caps.companionMentees }, LEGACY_ENTITLEMENTS, caps)).toBe("AT_CAPACITY");
  });
});
