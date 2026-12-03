/**
 * Which mentors a seeker may be matched with.
 *
 *   Trial (First Steps)  → Verified Peer (L1) or higher
 *   Companion / Pass     → Certified (L2) or higher
 *   Guide                → Credentialed Guide (L3) only
 *
 * Level filtering applies only when BOTH pricing_v2 and credentialing_v2 are
 * on (without credentialing there are no levels). Caps (15 Companion / 8
 * Guide active mentees) apply with credentialing_v2; otherwise the legacy
 * MentorProfile.maxSeekers is untouched (enforced nowhere today, as before).
 */

import type { MonetizationConfig, PlanEntitlements } from "../../config/monetization";
import { prisma } from "../../lib/prisma";
import { withRls, SYSTEM, type Tx } from "../../lib/rls";
import { getMonetizationConfig, isFeatureEnabled } from "../../lib/platform-settings";

export interface MentorEligibilityInput {
  level: number;
  matchingPaused: boolean;
  activeCompanionMentees: number;
  activeGuideMentees: number;
}

export type IneligibleReason = "LEVEL_TOO_LOW" | "MATCHING_PAUSED" | "AT_CAPACITY" | null;

export function mentorIneligibleReason(
  mentor: MentorEligibilityInput,
  entitlements: Pick<PlanEntitlements, "minMentorLevel" | "requiresCredentialedMentor">,
  caps: MonetizationConfig["payouts"]["caps"]
): IneligibleReason {
  if (mentor.matchingPaused) return "MATCHING_PAUSED";
  const minLevel = entitlements.requiresCredentialedMentor ? Math.max(3, entitlements.minMentorLevel) : entitlements.minMentorLevel;
  if (mentor.level < minLevel) return "LEVEL_TOO_LOW";
  if (entitlements.requiresCredentialedMentor) {
    if (mentor.activeGuideMentees >= caps.guideMentees) return "AT_CAPACITY";
  } else if (mentor.activeCompanionMentees >= caps.companionMentees) {
    return "AT_CAPACITY";
  }
  return null;
}

/**
 * Level + pause state + current load for a set of mentors. Pass a SYSTEM `tx`
 * to read inside a caller's transaction (e.g. while holding a capacity lock)
 * without needing a second pool connection.
 */
export async function loadMentorEligibility(mentorIds: string[], tx?: Tx): Promise<Map<string, MentorEligibilityInput>> {
  const asSystem = <T>(fn: (t: Tx) => Promise<T>): Promise<T> => (tx ? fn(tx) : withRls(SYSTEM, fn));
  const out = new Map<string, MentorEligibilityInput>();
  if (mentorIds.length === 0) return out;
  const profiles = await asSystem((t) => t.mentorCredentialProfile.findMany({ where: { userId: { in: mentorIds } } }));
  const byUser = new Map(profiles.map((p: any) => [p.userId, p]));

  // Active load per mentor: ACTIVE matches whose seeker holds a live Guide plan count as Guide.
  const matches = await (tx ?? prisma).match.findMany({
    where: { mentorId: { in: mentorIds }, status: "ACTIVE" },
    select: { mentorId: true, seekerId: true },
  });
  const seekerIds = [...new Set(matches.map((m) => m.seekerId))];
  const guideSeekers = new Set<string>();
  if (seekerIds.length) {
    const now = new Date();
    const subs = await asSystem((t) =>
      t.subscription.findMany({
        where: { userId: { in: seekerIds }, status: { in: ["ACTIVE", "PAST_DUE", "TRIALING"] }, currentPeriodEnd: { gt: now }, plan: { code: "GUIDE" } },
        select: { userId: true },
      })
    );
    subs.forEach((s: any) => guideSeekers.add(s.userId));
  }

  for (const id of mentorIds) {
    const p: any = byUser.get(id);
    const mine = matches.filter((m) => m.mentorId === id);
    const guide = mine.filter((m) => guideSeekers.has(m.seekerId)).length;
    out.set(id, {
      level: p?.level ?? 0,
      // Either an open safety review or overdue recertification blocks matching.
      matchingPaused: Boolean(p?.matchingPaused || p?.recertPaused),
      activeGuideMentees: guide,
      activeCompanionMentees: mine.length - guide,
    });
  }
  return out;
}

export interface MatchingPolicy {
  enforced: boolean;
  entitlements: PlanEntitlements;
  config: MonetizationConfig;
}

export async function matchingPolicyFor(entitlements: PlanEntitlements): Promise<MatchingPolicy> {
  // Pauses and caps apply as soon as credentialing_v2 is on (it launches
  // first). Level rules still wait for pricing_v2: until then everyone has the
  // legacy entitlements, whose minimum mentor level is 0.
  const [credentialing, config] = await Promise.all([isFeatureEnabled("credentialing_v2"), getMonetizationConfig()]);
  return { enforced: credentialing, entitlements, config };
}

/** Filter a mentor id list down to the ones this seeker may match with. */
export async function filterEligibleMentorIds(policy: MatchingPolicy, mentorIds: string[]): Promise<Set<string>> {
  if (!policy.enforced) return new Set(mentorIds);
  const map = await loadMentorEligibility(mentorIds);
  return new Set(
    mentorIds.filter((id) => mentorIneligibleReason(map.get(id)!, policy.entitlements, policy.config.payouts.caps) === null)
  );
}
