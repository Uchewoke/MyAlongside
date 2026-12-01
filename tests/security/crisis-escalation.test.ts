import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ send: vi.fn(), audit: vi.fn() }));

vi.mock("../../backend/src/lib/prisma", () => ({
  prisma: { match: { findUnique: async () => ({ id: "m1", seekerId: "seeker", mentorId: "mentor" }) } },
}));
vi.mock("../../backend/src/lib/rls", () => ({
  SYSTEM: { role: "SYSTEM" },
  adminCtx: () => ({ role: "ADMIN" }),
  withRls: async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn({}),
  currentRlsTx: () => undefined,
}));
vi.mock("../../backend/src/lib/audit", () => ({ writeAuditLogTx: h.audit }));
vi.mock("../../backend/src/services/email.service", () => ({ sendNotificationEmail: h.send }));

import { escalateCrisis } from "../../backend/src/services/credentialing/quality.service";

const saved = { safety: process.env.SAFETY_NOTIFY_TO, notify: process.env.NOTIFY_TO };
const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

beforeEach(() => {
  h.send.mockReset();
  process.env.SAFETY_NOTIFY_TO = "a@test.local, b@test.local";
  delete process.env.NOTIFY_TO;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  restore("SAFETY_NOTIFY_TO", saved.safety);
  restore("NOTIFY_TO", saved.notify);
  vi.restoreAllMocks();
});

describe("crisis escalation only claims an alert that was accepted for sending", () => {
  it("reports failure when nobody is configured, but still records the escalation and returns 988/911", async () => {
    delete process.env.SAFETY_NOTIFY_TO;
    const r = await escalateCrisis("seeker", "m1", "help");
    expect(r.safetyTeamNotified).toBe(false);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "SAFETY_CRISIS_ESCALATED" }));
    expect(r.resources).toHaveLength(2);
  });

  it("reports failure when every email is rejected or throws", async () => {
    h.send.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("network"));
    expect((await escalateCrisis("seeker", "m1", "")).safetyTeamNotified).toBe(false);
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it("reports success when at least one recipient's email is accepted", async () => {
    h.send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect((await escalateCrisis("seeker", "m1", "")).safetyTeamNotified).toBe(true);
  });

  it("falls back to NOTIFY_TO when SAFETY_NOTIFY_TO is present but blank", async () => {
    process.env.SAFETY_NOTIFY_TO = " ";
    process.env.NOTIFY_TO = "fallback@test.local";
    h.send.mockResolvedValue(true);
    expect((await escalateCrisis("seeker", "m1", "")).safetyTeamNotified).toBe(true);
    expect(h.send).toHaveBeenCalledWith("fallback@test.local", expect.any(String), expect.any(Array));
  });
});
