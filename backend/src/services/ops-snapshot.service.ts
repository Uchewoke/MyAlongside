// Aggregate, counts-only view of platform health for the AI Operations Manager.
//
// Data-minimisation rules (enforced by review and by tests):
//   - Only prisma `count` / `groupBy` / a single `findFirst` selecting a timestamp.
//   - NO personal data: names, emails, stories, report text, notes.
//   - NEVER touch the Message or CheckIn tables.
//   - Read-only: no create/update/delete anywhere in this file.

import { prisma } from "../lib/prisma";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** A metric we cannot calculate reliably yet. The model must report it as unavailable, never estimate. */
export interface UnavailableMetric {
  available: false;
  reason: string;
}

export interface OpsSnapshot {
  generatedAt: string;
  users: {
    total: number;
    byRole: Record<string, number>;
    new7d: number;
    new30d: number;
    banned: number;
  };
  mentors: {
    /** role = MENTOR, not banned, not deleted. */
    active: number;
    /** Active mentors whose profile is open to new seekers. */
    acceptingNewSeekers: number;
  };
  mentorApplications: {
    total: number;
    byStatus: Record<string, number>;
    new7d: number;
  };
  reports: {
    byStatus: Record<string, number>;
    openOldestAgeHours: number | null;
  };
  matches: {
    byStatus: Record<string, number>;
    new7d: number;
  };
  adminActivity: {
    pendingRoleChanges: number;
    activeImpersonations: number;
  };
  subscriptions: UnavailableMetric;
  revenue: UnavailableMetric;
}

function toMap(rows: { key: string; count: number }[]): Record<string, number> {
  return Object.fromEntries(rows.map((r) => [r.key, r.count]));
}

export async function buildOpsSnapshot(): Promise<OpsSnapshot> {
  const now = new Date();
  const since7d = new Date(now.getTime() - 7 * DAY_MS);
  const since30d = new Date(now.getTime() - 30 * DAY_MS);
  const liveUsers = { deletedAt: null };
  const activeMentor = { ...liveUsers, role: "MENTOR" as const, isBanned: false };

  const [
    usersTotal,
    usersByRole,
    usersNew7d,
    usersNew30d,
    usersBanned,
    mentorsActive,
    mentorsAccepting,
    leadsByStatus,
    leadsNew7d,
    reportsByStatus,
    oldestOpenReport,
    matchesByStatus,
    matchesNew7d,
    pendingRoleChanges,
    activeImpersonations,
  ] = await Promise.all([
    prisma.user.count({ where: liveUsers }),
    prisma.user.groupBy({ by: ["role"], where: liveUsers, _count: { _all: true } }),
    prisma.user.count({ where: { ...liveUsers, createdAt: { gte: since7d } } }),
    prisma.user.count({ where: { ...liveUsers, createdAt: { gte: since30d } } }),
    prisma.user.count({ where: { ...liveUsers, isBanned: true } }),
    prisma.user.count({ where: activeMentor }),
    prisma.user.count({ where: { ...activeMentor, mentorProfile: { is: { isAvailable: true } } } }),
    prisma.mentorLead.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.mentorLead.count({ where: { createdAt: { gte: since7d } } }),
    prisma.report.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.report.findFirst({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    prisma.match.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.match.count({ where: { createdAt: { gte: since7d } } }),
    prisma.roleChangeRequest.count({ where: { status: "PENDING" } }),
    prisma.impersonationSession.count({ where: { endedAt: null, expiresAt: { gt: now } } }),
  ]);

  const applicationsByStatus = toMap(leadsByStatus.map((r) => ({ key: r.status, count: r._count._all })));

  return {
    generatedAt: now.toISOString(),
    users: {
      total: usersTotal,
      byRole: toMap(usersByRole.map((r) => ({ key: r.role, count: r._count._all }))),
      new7d: usersNew7d,
      new30d: usersNew30d,
      banned: usersBanned,
    },
    mentors: {
      active: mentorsActive,
      acceptingNewSeekers: mentorsAccepting,
    },
    mentorApplications: {
      total: Object.values(applicationsByStatus).reduce((a, b) => a + b, 0),
      byStatus: applicationsByStatus,
      new7d: leadsNew7d,
    },
    reports: {
      byStatus: toMap(reportsByStatus.map((r) => ({ key: r.status, count: r._count._all }))),
      openOldestAgeHours: oldestOpenReport
        ? Math.round((now.getTime() - oldestOpenReport.createdAt.getTime()) / HOUR_MS)
        : null,
    },
    matches: {
      byStatus: toMap(matchesByStatus.map((r) => ({ key: r.status, count: r._count._all }))),
      new7d: matchesNew7d,
    },
    adminActivity: {
      pendingRoleChanges,
      activeImpersonations,
    },
    // The Stripe webhook only stores stripeCustomerId and nothing in the backend writes
    // User.subscriptionTier, so neither paid subscriptions nor revenue can be derived from
    // the database yet. Report them as unavailable instead of letting the model guess.
    subscriptions: {
      available: false,
      reason:
        "Subscription status is not stored in the database (the Stripe webhook only saves customer IDs and user.subscriptionTier is never updated).",
    },
    revenue: {
      available: false,
      reason:
        "MRR needs Stripe subscription data (status, price, interval, discounts, trials), which is not stored or connected yet.",
    },
  };
}
