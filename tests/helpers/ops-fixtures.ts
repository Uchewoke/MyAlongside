import type { OpsSnapshot } from "../../backend/src/services/ops-snapshot.service";

export function sampleSnapshot(overrides: Partial<OpsSnapshot> = {}): OpsSnapshot {
  return {
    generatedAt: "2026-10-28T12:00:00.000Z",
    users: { total: 120, byRole: { SEEKER: 90, MENTOR: 28, ADMIN: 2 }, new7d: 9, new30d: 31, banned: 1 },
    mentors: { active: 27, acceptingNewSeekers: 20 },
    mentorApplications: { total: 14, byStatus: { NEW: 4, QUALIFIED: 5, CONVERTED: 5 }, new7d: 3 },
    reports: { byStatus: { OPEN: 2, RESOLVED: 7 }, openOldestAgeHours: 30 },
    matches: { byStatus: { ACTIVE: 41, PENDING: 6 }, new7d: 8 },
    adminActivity: { pendingRoleChanges: 1, activeImpersonations: 0 },
    subscriptions: { available: false, reason: "Subscription status is not stored." },
    revenue: { available: false, reason: "MRR needs Stripe subscription data." },
    ...overrides,
  };
}
