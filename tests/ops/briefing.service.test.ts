import { describe, expect, it } from "vitest";
import {
  buildBriefingSections,
  parseRecommendations,
  ruleBasedRecommendations,
} from "../../backend/src/services/ops-briefing.service";
import { sampleSnapshot } from "../helpers/ops-fixtures";

const section = (key: string, snap = sampleSnapshot()) => buildBriefingSections(snap).find((s) => s.key === key)!;
const value = (key: string, label: string, snap = sampleSnapshot()) =>
  section(key, snap).items.find((i) => i.label === label)?.value;

describe("buildBriefingSections", () => {
  it("returns Users, Recruitment, Revenue and Growth in that order", () => {
    expect(buildBriefingSections(sampleSnapshot()).map((s) => s.title)).toEqual(["Users", "Recruitment", "Revenue", "Growth"]);
  });

  it("Users: registered users and active mentors come straight from the snapshot", () => {
    expect(value("users", "Registered users")).toBe("120");
    expect(value("users", "Active mentors")).toBe("27");
    expect(value("users", "Mentors accepting new seekers")).toBe("20");
  });

  it("Recruitment: lists every application status, with 0 for missing ones", () => {
    const s = section("recruitment");
    expect(s.items.map((i) => i.label)).toEqual([
      "Mentor applications (total)", "new", "qualified", "not ready", "contacted", "converted",
    ]);
    expect(value("recruitment", "qualified")).toBe("5");
    expect(value("recruitment", "not ready")).toBe("0");
  });

  it("Revenue: reports no figures and says why (no verified payment data)", () => {
    const s = section("revenue");
    expect(s.items).toEqual([]);
    expect(s.unavailable).toMatch(/no verified payment data/i);
    expect(s.unavailable).toContain(sampleSnapshot().subscriptions.reason);
  });

  it("Growth: registrations and application inflow, and states marketing metrics are not tracked", () => {
    expect(value("growth", "New registrations (7 days)")).toBe("9");
    expect(value("growth", "New registrations (30 days)")).toBe("31");
    expect(value("growth", "New mentor applications (7 days)")).toBe("3");
    expect(section("growth").unavailable).toMatch(/marketing channel metrics/i);
  });

  it("formats large numbers with thousands separators", () => {
    const snap = sampleSnapshot();
    snap.users.total = 18420;
    expect(value("users", "Registered users", snap)).toBe("18,420");
  });
});

describe("ruleBasedRecommendations", () => {
  it("always returns exactly three", () => {
    const quiet = sampleSnapshot({
      reports: { byStatus: {}, openOldestAgeHours: null },
      mentorApplications: { total: 0, byStatus: {}, new7d: 0 },
      adminActivity: { pendingRoleChanges: 0, activeImpersonations: 0 },
    });
    expect(ruleBasedRecommendations(quiet)).toHaveLength(3);
    expect(ruleBasedRecommendations(sampleSnapshot())).toHaveLength(3);
  });

  it("puts open safety reports first, citing their age", () => {
    const [first] = ruleBasedRecommendations(sampleSnapshot());
    expect(first.title).toMatch(/2 open safety reports/);
    expect(first.why).toMatch(/30 hours/);
    expect(first.where).toBe("Reports");
  });

  it("then pending role changes, then qualified applicants", () => {
    const recs = ruleBasedRecommendations(sampleSnapshot());
    expect(recs[1].where).toBe("Users");
    expect(recs[2].title).toMatch(/5 qualified mentor applicants/);
  });

  it("falls back to the data-gap recommendation when nothing is urgent", () => {
    const quiet = sampleSnapshot({
      reports: { byStatus: {}, openOldestAgeHours: null },
      mentorApplications: { total: 0, byStatus: {}, new7d: 0 },
      adminActivity: { pendingRoleChanges: 0, activeImpersonations: 0 },
    });
    expect(ruleBasedRecommendations(quiet).map((r) => r.title)).toContain("Connect verified subscription data");
  });

  it("never recommends anything based on revenue figures", () => {
    const text = JSON.stringify(ruleBasedRecommendations(sampleSnapshot())).toLowerCase();
    expect(text).not.toMatch(/\$|mrr of|revenue (is|was|grew)/);
  });
});

describe("parseRecommendations", () => {
  const item = (n: number) => ({ title: `Action ${n}`, why: `Because ${n}.`, where: "Reports" });
  const three = [item(1), item(2), item(3)];

  it("accepts exactly three well-formed items", () => {
    expect(parseRecommendations(JSON.stringify(three))).toEqual(three);
  });

  it("tolerates a markdown code fence around the JSON", () => {
    expect(parseRecommendations("```json\n" + JSON.stringify(three) + "\n```")).toEqual(three);
  });

  it.each([
    ["not JSON", "Here are my thoughts: ..."],
    ["an object, not an array", JSON.stringify({ title: "x" })],
    ["two items", JSON.stringify(three.slice(0, 2))],
    ["four items", JSON.stringify([...three, item(4)])],
    ["a missing field", JSON.stringify([item(1), item(2), { title: "x", why: "y" }])],
    ["a non-string field", JSON.stringify([item(1), item(2), { title: "x", why: "y", where: 5 }])],
    ["an empty field", JSON.stringify([item(1), item(2), { title: " ", why: "y", where: "Users" }])],
    ["an over-long title", JSON.stringify([item(1), item(2), { ...item(3), title: "x".repeat(121) }])],
    ["a null item", JSON.stringify([item(1), item(2), null])],
  ])("rejects %s (so the rule-based list is used)", (_label, text) => {
    expect(parseRecommendations(text)).toBeNull();
  });
});
