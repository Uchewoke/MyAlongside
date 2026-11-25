import { describe, expect, it } from "vitest";
import { DEFAULT_MONETIZATION_CONFIG } from "../../backend/src/config/monetization";
import { dueRatingWeeks, evaluateLadder, LADDER_STEPS, type LadderSnapshot } from "../../backend/src/services/credentialing/ladder";
import { gradeQuiz, publicQuiz, TRAINING_MODULES, AGREEMENTS } from "../../backend/src/services/credentialing/training-content";
import { dueReminderThreshold } from "../../backend/src/services/credentialing/jobs";

const cfg = DEFAULT_MONETIZATION_CONFIG.credentialing;
const now = new Date("2026-11-24T12:00:00Z");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const core = TRAINING_MODULES.filter((m) => m.tier === "CORE").map((m) => m.key);
const advanced = TRAINING_MODULES.filter((m) => m.tier === "ADVANCED").map((m) => m.key);
const live = TRAINING_MODULES.filter((m) => m.tier === "LIVE").map((m) => m.key);

const LEVEL1_STORED = ["application", "id_verification", "background_check", "lived_experience", "video_interview", "mentor_agreement", "code_of_conduct"] as const;

function snapshot(over: Partial<LadderSnapshot> = {}): LadderSnapshot {
  return {
    level: 0,
    storedSteps: {},
    probationStartedAt: null,
    mentoringMinutes: 0,
    ratingAverage: null,
    ratingCount: 0,
    substantiatedIncidents: 0,
    openIncidents: 0,
    passedModules: new Set(),
    coreModuleKeys: core,
    advancedModuleKeys: advanced,
    liveModuleKeys: live,
    hasVerifiedUnexpiredCredential: false,
    ...over,
  };
}

const level1Done = (): Partial<LadderSnapshot> => ({
  storedSteps: Object.fromEntries(LEVEL1_STORED.map((k) => [k, "PASSED"])) as any,
  passedModules: new Set(core),
});

const level2Done = (): Partial<LadderSnapshot> => ({
  level: 1,
  storedSteps: { ...(level1Done().storedSteps as any), supervisor_review_1: "PASSED", supervisor_review_2: "PASSED" },
  passedModules: new Set([...core, ...advanced]),
  probationStartedAt: daysAgo(91),
  mentoringMinutes: 20 * 60,
  ratingAverage: 4.6,
  ratingCount: 5,
});

describe("Alongside Mentor Ladder", () => {
  it("a new applicant qualifies for nothing and sees every Level 1 requirement", () => {
    const ev = evaluateLadder(snapshot(), cfg, now);
    expect(ev.qualifiesFor).toBe(0);
    expect(ev.missingForNext.map((s) => s.key).sort()).toEqual(LADDER_STEPS.filter((s) => s.level === 1).map((s) => s.key).sort());
  });

  it("Level 1 needs every core quiz passed", () => {
    const partial = evaluateLadder(snapshot({ ...level1Done(), passedModules: new Set(core.slice(1)) }), cfg, now);
    expect(partial.qualifiesFor).toBe(0);
    expect(partial.missingForNext.map((s) => s.key)).toEqual(["core_training"]);
    expect(evaluateLadder(snapshot(level1Done()), cfg, now).qualifiesFor).toBe(1);
  });

  it("Level 2 requires probation, hours, rating, no incidents, advanced training and 2 supervisor reviews", () => {
    expect(evaluateLadder(snapshot(level2Done()), cfg, now).qualifiesFor).toBe(2);
    const cases: [Partial<LadderSnapshot>, string][] = [
      [{ probationStartedAt: daysAgo(60) }, "probation"],
      [{ mentoringMinutes: 19 * 60 }, "mentoring_hours"],
      [{ ratingAverage: 4.4 }, "rating"],
      [{ ratingCount: 4 }, "rating"],
      [{ substantiatedIncidents: 1 }, "no_incidents"],
      [{ openIncidents: 1 }, "no_incidents"],
      [{ passedModules: new Set(core) }, "advanced_training"],
    ];
    for (const [over, key] of cases) {
      const ev = evaluateLadder(snapshot({ ...level2Done(), ...over }), cfg, now);
      expect(ev.qualifiesFor, key).toBe(1);
      expect(ev.missingForNext.map((s) => s.key)).toContain(key);
    }
  });

  it("Level 3 requires a verified, unexpired external credential plus live training and an observed session", () => {
    const base = { ...level2Done(), level: 2, passedModules: new Set([...core, ...advanced, ...live]) };
    const without = evaluateLadder(snapshot({ ...base, storedSteps: { ...(base.storedSteps as any), observed_session: "PASSED" } }), cfg, now);
    expect(without.qualifiesFor).toBe(2);
    expect(without.missingForNext.map((s) => s.key)).toEqual(["external_credential"]);
    const full = evaluateLadder(snapshot({ ...base, hasVerifiedUnexpiredCredential: true, storedSteps: { ...(base.storedSteps as any), observed_session: "PASSED" } }), cfg, now);
    expect(full.qualifiesFor).toBe(3);
    expect(full.nextLevel).toBe(3);
  });

  it("a training module passed at an old version doesn't count (handled by the snapshot loader)", () => {
    // passedModules only ever contains current-version passes; an empty set means "re-take".
    expect(evaluateLadder(snapshot({ ...level1Done(), passedModules: new Set() }), cfg, now).qualifiesFor).toBe(0);
  });

  it("rating prompts open at weeks 2, 6 and 12 and are asked once", () => {
    expect(dueRatingWeeks(daysAgo(13), [], cfg.ratingWeeks, now)).toEqual([]);
    expect(dueRatingWeeks(daysAgo(14), [], cfg.ratingWeeks, now)).toEqual([2]);
    expect(dueRatingWeeks(daysAgo(90), [2], cfg.ratingWeeks, now)).toEqual([6, 12]);
  });
});

describe("training content and grading", () => {
  it("grades server-side; ≥85% needed (e.g. 3/4 = 75% fails)", () => {
    const crisis = TRAINING_MODULES.find((m) => m.key === "core_crisis")!;
    const all = Object.fromEntries(crisis.quiz.map((q) => [q.id, q.answerIndex]));
    expect(gradeQuiz(crisis.quiz, all).scorePercent).toBe(100);
    const oneWrong = { ...all, [crisis.quiz[0].id]: (crisis.quiz[0].answerIndex + 1) % crisis.quiz[0].options.length };
    expect(gradeQuiz(crisis.quiz, oneWrong).scorePercent).toBe(75);
    expect(gradeQuiz(crisis.quiz, {}).scorePercent).toBe(0);
  });

  it("never sends answers to the browser", () => {
    for (const m of TRAINING_MODULES) {
      for (const q of publicQuiz(m.quiz)) expect(q).not.toHaveProperty("answerIndex");
    }
  });

  it("every module has lessons, a quiz and valid answer keys; all required topics exist", () => {
    for (const m of TRAINING_MODULES) {
      expect(m.lessons.length).toBeGreaterThan(0);
      expect(m.quiz.length).toBeGreaterThanOrEqual(3);
      for (const q of m.quiz) expect(q.answerIndex).toBeLessThan(q.options.length);
    }
    expect(core).toEqual(expect.arrayContaining(["core_role_scope", "core_boundaries", "core_active_listening", "core_confidentiality", "core_crisis", "core_mandated_reporting", "core_cultural_humility", "core_self_care"]));
    expect(advanced).toEqual(expect.arrayContaining(["adv_trauma_informed", "adv_divorce_separation", "adv_mentor_switch"]));
    expect(live).toHaveLength(3);
  });

  it("the crisis module covers 988, 911 and the in-app Escalate button", () => {
    const text = JSON.stringify(TRAINING_MODULES.find((m) => m.key === "core_crisis"));
    expect(text).toMatch(/988/);
    expect(text).toMatch(/911/);
    expect(text).toMatch(/Escalate/);
  });

  it("the mentor agreement is marked as a placeholder pending legal review and says independent contractor", () => {
    expect(AGREEMENTS.mentor_agreement.title).toMatch(/PLACEHOLDER/);
    expect(AGREEMENTS.mentor_agreement.body).toMatch(/independent contractor/);
  });
});

describe("credential expiry reminders", () => {
  const expires = new Date(now.getTime() + 45 * 86_400_000);
  it("sends the 60-day reminder once, then 30, then 7", () => {
    expect(dueReminderThreshold(expires, [60, 30, 7], [], now)).toBe(60);
    expect(dueReminderThreshold(expires, [60, 30, 7], [60], now)).toBeNull();
    expect(dueReminderThreshold(new Date(now.getTime() + 20 * 86_400_000), [60, 30, 7], [60], now)).toBe(30);
  });
  it("a late run sends the most urgent reminder, not a stale one", () => {
    expect(dueReminderThreshold(new Date(now.getTime() + 5 * 86_400_000), [60, 30, 7], [], now)).toBe(7);
  });
  it("nothing after expiry (the downgrade handles it)", () => {
    expect(dueReminderThreshold(new Date(now.getTime() - 1000), [60, 30, 7], [], now)).toBeNull();
  });
});

describe("recertification renewal date (review 2 #10)", () => {
  it("a late recertifier gets a full cycle from today, not from the old due date", async () => {
    const { nextRecertDue } = await import("../../backend/src/services/credentialing/jobs");
    // The review's scenario: due 2025-01-01, recertified in 2026-03.
    const late = nextRecertDue(new Date("2025-01-01T00:00:00Z"), new Date("2026-03-10T00:00:00Z"), 12);
    expect(late.toISOString()).toBe("2027-03-10T00:00:00.000Z");
  });
  it("an early renewal keeps the original anniversary", async () => {
    const { nextRecertDue } = await import("../../backend/src/services/credentialing/jobs");
    expect(nextRecertDue(new Date("2026-12-01T00:00:00Z"), new Date("2026-11-20T00:00:00Z"), 12).toISOString()).toBe("2027-12-01T00:00:00.000Z");
  });
});

describe("recertification renewal date is month-end safe (review 3 #10)", () => {
  it("clamps to the end of a shorter target month instead of overflowing", async () => {
    const { nextRecertDue } = await import("../../backend/src/services/credentialing/jobs");
    // Late recertifier processed on Jan 31 with a 1-month cycle: Feb 28, not Mar 3.
    expect(nextRecertDue(new Date("2025-06-01T00:00:00Z"), new Date("2027-01-31T00:00:00Z"), 1).toISOString()).toBe("2027-02-28T00:00:00.000Z");
    expect(nextRecertDue(new Date("2025-06-01T00:00:00Z"), new Date("2028-01-31T00:00:00Z"), 1).toISOString()).toBe("2028-02-29T00:00:00.000Z");
  });
});
