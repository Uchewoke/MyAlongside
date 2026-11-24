/**
 * The Alongside Mentor Ladder.
 *
 *   0 Applicant          → nothing public
 *   1 Verified Peer      → volunteer; trial mentees only
 *   2 Certified          → paid Companion mentoring
 *   3 Credentialed Guide → Guide plan + live sessions
 *
 * Requirements are either STORED (a CredentialStep row a human or vendor
 * sets: ID check, background check, interview, signatures, supervisor
 * reviews, observed session) or COMPUTED from data (training, probation,
 * hours, rating, incidents, external credential). `evaluateLadder` is pure.
 */

import type { MonetizationConfig } from "../../config/monetization";
import { MENTOR_LEVEL_NAMES } from "../../config/monetization";

export type StepKey =
  | "application"
  | "id_verification"
  | "background_check"
  | "lived_experience"
  | "video_interview"
  | "core_training"
  | "mentor_agreement"
  | "code_of_conduct"
  | "probation"
  | "mentoring_hours"
  | "rating"
  | "no_incidents"
  | "advanced_training"
  | "supervisor_review_1"
  | "supervisor_review_2"
  | "external_credential"
  | "live_training"
  | "observed_session";

export interface StepDef {
  key: StepKey;
  level: 1 | 2 | 3;
  label: string;
  kind: "stored" | "computed";
}

export const LADDER_STEPS: StepDef[] = [
  { key: "application", level: 1, label: "Application submitted", kind: "stored" },
  { key: "id_verification", level: 1, label: "ID verification", kind: "stored" },
  { key: "background_check", level: 1, label: "Background check cleared", kind: "stored" },
  { key: "lived_experience", level: 1, label: "Lived-experience statement approved", kind: "stored" },
  { key: "video_interview", level: 1, label: "Video interview passed", kind: "stored" },
  { key: "core_training", level: 1, label: "Core training passed (≥85% on each quiz)", kind: "computed" },
  { key: "mentor_agreement", level: 1, label: "Mentor agreement e-signed", kind: "stored" },
  { key: "code_of_conduct", level: 1, label: "Code of Conduct e-signed", kind: "stored" },
  { key: "probation", level: 2, label: "90-day probation complete", kind: "computed" },
  { key: "mentoring_hours", level: 2, label: "20+ hours of mentoring", kind: "computed" },
  { key: "rating", level: 2, label: "Rolling rating ≥ 4.5 (5+ ratings)", kind: "computed" },
  { key: "no_incidents", level: 2, label: "No substantiated safety incidents", kind: "computed" },
  { key: "advanced_training", level: 2, label: "Advanced training passed", kind: "computed" },
  { key: "supervisor_review_1", level: 2, label: "Supervisor conversation review #1", kind: "stored" },
  { key: "supervisor_review_2", level: 2, label: "Supervisor conversation review #2", kind: "stored" },
  { key: "external_credential", level: 3, label: "Verified external credential", kind: "computed" },
  { key: "live_training", level: 3, label: "Live-session training passed", kind: "computed" },
  { key: "observed_session", level: 3, label: "Observed live session passed", kind: "stored" },
];

export type StepStatus = "NOT_STARTED" | "PENDING" | "PASSED" | "FAILED" | "EXPIRED";

export interface LadderSnapshot {
  level: number;
  storedSteps: Partial<Record<StepKey, StepStatus>>;
  probationStartedAt: Date | null;
  mentoringMinutes: number;
  ratingAverage: number | null;
  ratingCount: number;
  substantiatedIncidents: number;
  openIncidents: number;
  /** Module keys passed at the module's current version. */
  passedModules: Set<string>;
  coreModuleKeys: string[];
  advancedModuleKeys: string[];
  liveModuleKeys: string[];
  hasVerifiedUnexpiredCredential: boolean;
}

export interface StepResult extends StepDef {
  status: StepStatus;
  detail?: string;
}

export interface LadderEvaluation {
  level: number;
  levelName: string;
  /** Highest level whose requirements (and all lower ones) are fully met. */
  qualifiesFor: number;
  nextLevel: number | null;
  steps: StepResult[];
  missingForNext: StepResult[];
}

function allPassed(keys: string[], passed: Set<string>): boolean {
  return keys.length > 0 && keys.every((k) => passed.has(k));
}

function countPassed(keys: string[], passed: Set<string>): number {
  return keys.filter((k) => passed.has(k)).length;
}

export function evaluateLadder(s: LadderSnapshot, config: MonetizationConfig["credentialing"], now = new Date()): LadderEvaluation {
  const computed = (key: StepKey): { status: StepStatus; detail?: string } => {
    switch (key) {
      case "core_training":
        return { status: allPassed(s.coreModuleKeys, s.passedModules) ? "PASSED" : countPassed(s.coreModuleKeys, s.passedModules) ? "PENDING" : "NOT_STARTED", detail: `${countPassed(s.coreModuleKeys, s.passedModules)}/${s.coreModuleKeys.length} modules` };
      case "advanced_training":
        return { status: allPassed(s.advancedModuleKeys, s.passedModules) ? "PASSED" : countPassed(s.advancedModuleKeys, s.passedModules) ? "PENDING" : "NOT_STARTED", detail: `${countPassed(s.advancedModuleKeys, s.passedModules)}/${s.advancedModuleKeys.length} modules` };
      case "live_training":
        return { status: allPassed(s.liveModuleKeys, s.passedModules) ? "PASSED" : countPassed(s.liveModuleKeys, s.passedModules) ? "PENDING" : "NOT_STARTED", detail: `${countPassed(s.liveModuleKeys, s.passedModules)}/${s.liveModuleKeys.length} modules` };
      case "probation": {
        if (!s.probationStartedAt) return { status: "NOT_STARTED", detail: "Starts when you reach Verified Peer" };
        const ends = new Date(s.probationStartedAt.getTime() + config.probationDays * 86_400_000);
        if (now >= ends) return { status: "PASSED" };
        return { status: "PENDING", detail: `${Math.ceil((ends.getTime() - now.getTime()) / 86_400_000)} days left` };
      }
      case "mentoring_hours": {
        const hours = s.mentoringMinutes / 60;
        return { status: hours >= config.level2MinMentoringHours ? "PASSED" : hours > 0 ? "PENDING" : "NOT_STARTED", detail: `${hours.toFixed(1)} / ${config.level2MinMentoringHours} hours` };
      }
      case "rating": {
        if (s.ratingCount < config.level2MinRatings) return { status: s.ratingCount ? "PENDING" : "NOT_STARTED", detail: `${s.ratingCount}/${config.level2MinRatings} ratings` };
        return { status: (s.ratingAverage ?? 0) >= config.level2MinRating ? "PASSED" : "FAILED", detail: `${(s.ratingAverage ?? 0).toFixed(2)} average` };
      }
      case "no_incidents":
        if (s.substantiatedIncidents > 0) return { status: "FAILED", detail: "Substantiated incident on record" };
        if (s.openIncidents > 0) return { status: "PENDING", detail: "Under review" };
        return { status: "PASSED" };
      case "external_credential":
        return { status: s.hasVerifiedUnexpiredCredential ? "PASSED" : "NOT_STARTED" };
      default:
        return { status: "NOT_STARTED" };
    }
  };

  const steps: StepResult[] = LADDER_STEPS.map((def) => {
    const r = def.kind === "stored" ? { status: s.storedSteps[def.key] ?? "NOT_STARTED" } : computed(def.key);
    return { ...def, ...r };
  });

  let qualifiesFor = 0;
  for (const lvl of [1, 2, 3] as const) {
    if (steps.filter((st) => st.level === lvl).every((st) => st.status === "PASSED")) qualifiesFor = lvl;
    else break;
  }

  const nextLevel = s.level >= 3 ? null : s.level + 1;
  const missingForNext = nextLevel
    ? steps.filter((st) => st.level <= nextLevel && st.status !== "PASSED")
    : [];

  return { level: s.level, levelName: MENTOR_LEVEL_NAMES[s.level], qualifiesFor, nextLevel, steps, missingForNext };
}

/** Rolling rating over a window of ratings. */
export function rollingRating(scores: number[]): { average: number | null; count: number } {
  if (scores.length === 0) return { average: null, count: 0 };
  return { average: scores.reduce((a, b) => a + b, 0) / scores.length, count: scores.length };
}

/** Which rating prompts (weeks 2/6/12) are due for a match that started at `startedAt`. */
export function dueRatingWeeks(startedAt: Date, alreadyRated: number[], weeks: number[], now = new Date()): number[] {
  const ageDays = (now.getTime() - startedAt.getTime()) / 86_400_000;
  return weeks.filter((w) => ageDays >= w * 7 && !alreadyRated.includes(w));
}

/**
 * Mentoring time estimate used for the 20-hour Level 2 requirement:
 * live-session minutes + a fixed allowance per (conversation, day) on which
 * the mentor replied. Configurable later if the team wants a different model.
 */
export const ASYNC_MINUTES_PER_ACTIVE_DAY = 15;

export function estimateMentoringMinutes(liveMinutes: number, mentorActiveConversationDays: number): number {
  return liveMinutes + mentorActiveConversationDays * ASYNC_MINUTES_PER_ACTIVE_DAY;
}
