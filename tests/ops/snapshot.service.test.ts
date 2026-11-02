import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A fake Prisma client that (1) records every call and (2) THROWS if the snapshot
// touches a model it should never read (Message, CheckIn, ...) or does anything
// other than a read-only aggregate.
const h = vi.hoisted(() => {
  const ALLOWED_MODELS = new Set(["user", "mentorLead", "report", "match", "roleChangeRequest", "impersonationSession"]);
  const READ_METHODS = new Set(["count", "groupBy", "findFirst"]);
  const calls: { model: string; method: string; args: any }[] = [];
  const state = {
    respond: (_model: string, method: string, _args: any): any =>
      method === "count" ? 0 : method === "groupBy" ? [] : null,
  };
  const modelProxy = (model: string) =>
    new Proxy(
      {},
      {
        get: (_t, method: string) => async (args: any) => {
          calls.push({ model, method, args });
          if (!ALLOWED_MODELS.has(model)) throw new Error(`Forbidden model accessed: ${model}`);
          if (!READ_METHODS.has(method)) throw new Error(`Forbidden operation: ${model}.${method}`);
          return state.respond(model, method, args);
        },
      }
    );
  const prisma = new Proxy({}, { get: (_t, model: string) => modelProxy(model) });
  return { calls, state, prisma };
});

vi.mock("../../backend/src/lib/prisma", () => ({ prisma: h.prisma }));

import { buildOpsSnapshot } from "../../backend/src/services/ops-snapshot.service";

const NOW = new Date("2026-10-28T12:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  h.calls.length = 0;
  h.state.respond = (_m, method) => (method === "count" ? 0 : method === "groupBy" ? [] : null);
});
afterEach(() => vi.useRealTimers());

describe("buildOpsSnapshot — data minimisation and read-only", () => {
  it("only runs read-only aggregates on the allowed models", async () => {
    await buildOpsSnapshot();
    expect(h.calls.length).toBeGreaterThan(0);
    for (const c of h.calls) {
      expect(["count", "groupBy", "findFirst"]).toContain(c.method);
    }
    const models = new Set(h.calls.map((c) => c.model));
    expect(models.has("checkIn")).toBe(false);
    expect(models.has("message")).toBe(false);
    expect(models.has("conversation")).toBe(false);
  });

  it("the only row it fetches is a single timestamp (no text columns)", async () => {
    await buildOpsSnapshot();
    const rowReads = h.calls.filter((c) => c.method === "findFirst");
    expect(rowReads).toHaveLength(1);
    expect(rowReads[0].model).toBe("report");
    expect(rowReads[0].args.select).toEqual({ createdAt: true });
  });

  it("contains no personal-data fields anywhere in the output", async () => {
    const json = JSON.stringify(await buildOpsSnapshot()).toLowerCase();
    for (const key of ["email", "name", "story", "note", "details", "message", "mood", "checkin"]) {
      expect(json).not.toContain(key);
    }
  });
});

describe("buildOpsSnapshot — metric definitions", () => {
  it("excludes soft-deleted users from every user count", async () => {
    await buildOpsSnapshot();
    const userReads = h.calls.filter((c) => c.model === "user");
    expect(userReads.length).toBeGreaterThan(0);
    for (const c of userReads) expect(c.args.where.deletedAt).toBeNull();
  });

  it("defines an active mentor as role MENTOR, not banned, not deleted", async () => {
    await buildOpsSnapshot();
    const mentorCounts = h.calls.filter((c) => c.model === "user" && c.args.where?.role === "MENTOR");
    expect(mentorCounts).toHaveLength(2);
    for (const c of mentorCounts) {
      expect(c.args.where).toMatchObject({ role: "MENTOR", isBanned: false, deletedAt: null });
    }
    const accepting = mentorCounts.filter((c) => c.args.where.mentorProfile);
    expect(accepting).toHaveLength(1);
    expect(accepting[0].args.where.mentorProfile).toEqual({ is: { isAvailable: true } });
  });

  it("maps application statuses into a plain record and totals them", async () => {
    h.state.respond = (model, method) => {
      if (model === "mentorLead" && method === "groupBy") {
        return [
          { status: "NEW", _count: { _all: 3 } },
          { status: "QUALIFIED", _count: { _all: 2 } },
        ];
      }
      return method === "count" ? 0 : method === "groupBy" ? [] : null;
    };
    const s = await buildOpsSnapshot();
    expect(s.mentorApplications.byStatus).toEqual({ NEW: 3, QUALIFIED: 2 });
    expect(s.mentorApplications.total).toBe(5);
  });

  it("reports mentor and user counts from the database counts", async () => {
    h.state.respond = (model, method, args) => {
      if (model === "user" && method === "count") {
        if (args.where?.role === "MENTOR") return args.where.mentorProfile ? 7 : 11;
        if (args.where?.isBanned === true) return 2;
        if (args.where?.createdAt) return 4;
        return 50;
      }
      return method === "count" ? 0 : method === "groupBy" ? [] : null;
    };
    const s = await buildOpsSnapshot();
    expect(s.users.total).toBe(50);
    expect(s.users.banned).toBe(2);
    expect(s.mentors).toEqual({ active: 11, acceptingNewSeekers: 7 });
  });

  it("computes the age of the oldest open report in hours", async () => {
    h.state.respond = (model, method) =>
      model === "report" && method === "findFirst"
        ? { createdAt: new Date(NOW.getTime() - 5 * 60 * 60 * 1000) }
        : method === "count" ? 0 : method === "groupBy" ? [] : null;
    expect((await buildOpsSnapshot()).reports.openOldestAgeHours).toBe(5);
  });

  it("returns null age when there are no open reports", async () => {
    expect((await buildOpsSnapshot()).reports.openOldestAgeHours).toBeNull();
  });

  it("counts only live impersonation sessions (not ended, not expired)", async () => {
    await buildOpsSnapshot();
    const call = h.calls.find((c) => c.model === "impersonationSession")!;
    expect(call.args.where.endedAt).toBeNull();
    expect(call.args.where.expiresAt.gt).toEqual(NOW);
  });

  it("marks subscriptions and revenue as unavailable instead of estimating them", async () => {
    const s = await buildOpsSnapshot();
    expect(s.subscriptions.available).toBe(false);
    expect(s.subscriptions.reason).toMatch(/not stored/i);
    expect(s.revenue.available).toBe(false);
    expect(s.revenue.reason).toMatch(/stripe/i);
  });
});
