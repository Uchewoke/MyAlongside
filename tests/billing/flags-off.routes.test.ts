import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DEFAULT_MONETIZATION_CONFIG } from "../../backend/src/config/monetization";

// Real Express routers + real permission/auth middleware. Flags are all OFF and
// the database is faked: this proves "all three flags off = current behavior".
const h = vi.hoisted(() => ({ flags: { pricing_v2: false, credentialing_v2: false, mentor_payouts: false } as Record<string, boolean>, audit: vi.fn() }));

vi.mock("../../backend/src/lib/prisma", () => ({
  prisma: {
    // Plain functions (not vi.fn): the suite runs with clearMocks, which must not wipe these.
    user: { findUnique: async (a: any) => { console.log("MOCK_USER_LOOKUP", JSON.stringify(a)); return { id: "u1", isBanned: false, deletedAt: null }; } },
    impersonationSession: { findUnique: async () => null },
    match: { findUnique: async () => ({ id: "m1", mentorId: "mentor", seekerId: "u1" }) },
  },
}));
vi.mock("../../backend/src/lib/rls", () => ({
  SYSTEM: { role: "SYSTEM" },
  adminCtx: (id: string) => ({ role: "ADMIN", userId: id }),
  userCtx: () => ({ role: "SEEKER" }),
  withRls: async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn({ auditLog: { create: h.audit } }),
}));
vi.mock("../../backend/src/lib/platform-settings", () => ({
  isFeatureEnabled: async (f: string) => h.flags[f] ?? false,
  getAllFlags: async () => ({ ...h.flags }),
  getMonetizationConfig: async () => DEFAULT_MONETIZATION_CONFIG,
  invalidateSettingsCache: () => undefined,
  setPlatformSetting: async () => undefined,
  deepMerge: (a: unknown) => a,
}));
vi.mock("../../backend/src/services/email.service", () => ({ sendNotificationEmail: async () => true, sendPasswordResetEmail: async () => true }));

const SECRET = process.env.JWT_SECRET as string;
const token = (role: string, sub = "u1") => jwt.sign({ sub, role, jti: `j-${role}` }, SECRET, { expiresIn: "5m" });

let server: Server;
let base = "";

beforeAll(async () => {
  const express = (await import("express")).default;
  const billing = (await import("../../backend/src/routes/billing.routes")).default;
  const credentialing = (await import("../../backend/src/routes/credentialing.routes")).default;
  const payouts = (await import("../../backend/src/routes/payouts.routes")).default;
  const adminMonetization = (await import("../../backend/src/routes/admin-monetization.routes")).default;
  const { denyUndeclared } = await import("../../backend/src/middleware/permissions.middleware");
  const app = express();
  app.use(express.json());
  app.use("/api/billing", billing);
  app.use("/api/credentialing", credentialing);
  app.use("/api/payouts", payouts);
  app.use("/api/admin/monetization", adminMonetization);
  app.use(denyUndeclared);
  app.use((_req, res) => res.status(404).json({ error: "Route not found." }));
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const call = (method: string, path: string, role?: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(role ? { Authorization: `Bearer ${token(role)}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("all flags off → new features are invisible", () => {
  it("the public catalog reports pricing as disabled", async () => {
    const res = await call("GET", "/api/billing/catalog");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ enabled: false, plans: [] });
  });

  it("feature flags endpoint reports everything off", async () => {
    expect(await (await call("GET", "/api/billing/features")).json()).toEqual({ pricing_v2: false, credentialing_v2: false, mentor_payouts: false });
  });

  it.each([
    ["GET", "/api/billing/me", "SEEKER"],
    ["POST", "/api/billing/checkout", "SEEKER"],
    ["POST", "/api/billing/redeem", "SEEKER"],
    ["POST", "/api/billing/scholarships", "SEEKER"],
    ["POST", "/api/billing/pause", "SEEKER"],
    ["POST", "/api/billing/live/sessions", "SEEKER"],
    ["GET", "/api/billing/sponsor-report?token=xxxxxxxxxxxxxxxxxxxxxxxx", undefined],
    ["GET", "/api/credentialing/ladder", "MENTOR"],
    ["GET", "/api/credentialing/training", "MENTOR"],
    ["POST", "/api/credentialing/incidents", "SEEKER"],
    ["GET", "/api/payouts/me", "MENTOR"],
    ["POST", "/api/payouts/onboarding", "MENTOR"],
  ])("%s %s → 404", async (method, path, role) => {
    expect((await call(method, path, role, method === "GET" ? undefined : {})).status).toBe(404);
  });

  it("the crisis Escalate button works even with every flag off", async () => {
    const res = await call("POST", "/api/credentialing/escalate", "MENTOR", { matchId: "m1", note: "" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(JSON.stringify(body)).toMatch(/988/);
    expect(JSON.stringify(body)).toMatch(/911/);
  });
});

describe("auth on the new surfaces", () => {
  it("billing and payouts need a session", async () => {
    expect((await call("GET", "/api/billing/me")).status).toBe(401);
    expect((await call("GET", "/api/payouts/me")).status).toBe(401);
  });

  it("payout endpoints are mentor-only", async () => {
    expect((await call("GET", "/api/payouts/me", "SEEKER")).status).toBe(403);
  });

  it.each(["SEEKER", "MENTOR"])("admin monetization APIs refuse %s", async (role) => {
    for (const path of ["/api/admin/monetization/metrics", "/api/admin/monetization/payouts/batches", "/api/admin/monetization/credentialing/queue", "/api/admin/monetization/sponsors"]) {
      expect((await call("GET", path, role)).status).toBe(403);
    }
  });

  it("money-moving admin actions demand step-up MFA even for an admin", async () => {
    for (const [method, path] of [
      ["PUT", "/api/admin/monetization/flags/pricing_v2"],
      ["POST", "/api/admin/monetization/prices"],
      ["POST", "/api/admin/monetization/payouts/batches/b1/approve"],
      ["POST", "/api/admin/monetization/payouts/batches/b1/execute"],
      ["POST", "/api/admin/monetization/payouts/adjustments"],
      ["POST", "/api/admin/monetization/pool/adjust"],
    ]) {
      const res = await call(method, path, "ADMIN", {});
      expect(res.status, path).toBe(401);
      expect((await res.json()).stepUpHeader).toBe("x-stepup-code");
    }
  });
});
