// Structured Operations briefing: Users / Recruitment / Revenue / Growth are built
// deterministically from the snapshot (so figures can never be invented by the model);
// only the three Recommendations involve Claude, with a rule-based fallback.
// Pure functions — no database access, no network.

import type { OpsSnapshot } from "./ops-snapshot.service";

export interface BriefingItem {
  label: string;
  value: string;
}

export interface BriefingSection {
  key: "users" | "recruitment" | "revenue" | "growth";
  title: string;
  items: BriefingItem[];
  /** Set when part or all of the section cannot be reported from verified data. */
  unavailable?: string;
}

export interface Recommendation {
  title: string;
  why: string;
  /** The admin page where a human would act on it. */
  where: string;
}

const APPLICATION_STATUS_ORDER = ["NEW", "QUALIFIED", "NOT_READY", "CONTACTED", "CONVERTED"] as const;

const n = (v: number): string => v.toLocaleString("en-US");

export function buildBriefingSections(s: OpsSnapshot): BriefingSection[] {
  return [
    {
      key: "users",
      title: "Users",
      items: [
        { label: "Registered users", value: n(s.users.total) },
        { label: "Active mentors", value: n(s.mentors.active) },
        { label: "Mentors accepting new seekers", value: n(s.mentors.acceptingNewSeekers) },
        { label: "Suspended accounts", value: n(s.users.banned) },
      ],
    },
    {
      key: "recruitment",
      title: "Recruitment",
      items: [
        { label: "Mentor applications (total)", value: n(s.mentorApplications.total) },
        ...APPLICATION_STATUS_ORDER.map((status) => ({
          label: status.replace("_", " ").toLowerCase(),
          value: n(s.mentorApplications.byStatus[status] ?? 0),
        })),
      ],
    },
    {
      key: "revenue",
      title: "Revenue",
      items: [],
      unavailable: `Not reported: no verified payment data. ${s.subscriptions.reason} ${s.revenue.reason}`,
    },
    {
      key: "growth",
      title: "Growth",
      items: [
        { label: "New registrations (7 days)", value: n(s.users.new7d) },
        { label: "New registrations (30 days)", value: n(s.users.new30d) },
        { label: "New mentor applications (7 days)", value: n(s.mentorApplications.new7d) },
        { label: "New matches (7 days)", value: n(s.matches.new7d) },
      ],
      unavailable: "Marketing channel metrics (traffic, campaign results, conversion) are not tracked in the database.",
    },
  ];
}

/** Deterministic recommendations, highest priority first. Used when Claude is unavailable or returns something unusable. */
export function ruleBasedRecommendations(s: OpsSnapshot): Recommendation[] {
  const recs: Recommendation[] = [];
  const openReports = s.reports.byStatus.OPEN ?? 0;
  const qualified = s.mentorApplications.byStatus.QUALIFIED ?? 0;
  const newApps = s.mentorApplications.byStatus.NEW ?? 0;

  if (openReports > 0) {
    const age = s.reports.openOldestAgeHours;
    recs.push({
      title: `Review ${openReports} open safety report${openReports === 1 ? "" : "s"}`,
      why: age == null ? "Safety reports come before growth work." : `The oldest has been open for about ${age} hour${age === 1 ? "" : "s"}.`,
      where: "Reports",
    });
  }
  if (s.adminActivity.pendingRoleChanges > 0) {
    recs.push({
      title: `Decide ${s.adminActivity.pendingRoleChanges} pending role change${s.adminActivity.pendingRoleChanges === 1 ? "" : "s"}`,
      why: "Role changes need a second admin's approval, so they wait until someone else acts.",
      where: "Users",
    });
  }
  if (qualified > 0) {
    recs.push({
      title: `Contact ${qualified} qualified mentor applicant${qualified === 1 ? "" : "s"}`,
      why: "They passed screening and are waiting for a human to reach out.",
      where: "Mentor Leads",
    });
  }
  if (newApps > 0) {
    recs.push({
      title: `Look at ${newApps} new mentor application${newApps === 1 ? "" : "s"}`,
      why: "They have not been reviewed yet.",
      where: "Mentor Leads",
    });
  }
  if (s.mentors.active > 0 && s.mentors.acceptingNewSeekers / s.mentors.active < 0.5) {
    recs.push({
      title: "Boost mentor capacity",
      why: `Only ${s.mentors.acceptingNewSeekers} of ${s.mentors.active} active mentors are accepting new seekers.`,
      where: "AI Marketing Team",
    });
  }
  // Always-true gap, so there are always at least three.
  recs.push({
    title: "Connect verified subscription data",
    why: "Paid subscriptions and revenue cannot be reported until Stripe subscription status is stored or read from Stripe.",
    where: "Operations setup (engineering)",
  });
  recs.push({
    title: "Plan this week's mentor and mentee outreach",
    why: `New registrations are ${s.users.new7d} this week and ${s.users.new30d} over 30 days.`,
    where: "AI Marketing Team",
  });
  recs.push({
    title: "Check on pending and paused matches",
    why: `${s.matches.byStatus.PENDING ?? 0} matches are pending and ${s.matches.byStatus.ACTIVE ?? 0} are active.`,
    where: "Match Finder",
  });
  return recs.slice(0, 3);
}

/**
 * Accepts the model's reply only if it is a JSON array of exactly three well-formed items.
 * Anything else returns null so the caller falls back to the rule-based list.
 */
export function parseRecommendations(text: string): Recommendation[] | null {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) return null;

  const out: Recommendation[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) return null;
    const { title, why, where } = item as Record<string, unknown>;
    if (typeof title !== "string" || typeof why !== "string" || typeof where !== "string") return null;
    const t = title.trim(), w = why.trim(), p = where.trim();
    if (!t || !w || !p || t.length > 120 || w.length > 400 || p.length > 60) return null;
    out.push({ title: t, why: w, where: p });
  }
  return out;
}
