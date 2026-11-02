import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sampleSnapshot } from "../helpers/ops-fixtures";

// Real Express app + real route/permission/auth middleware. Only the database,
// Claude and the audit writer are faked.
const h = vi.hoisted(() => ({
  user: { id: "admin-1", isBanned: false, deletedAt: null } as any,
  impersonation: null as any,
  audit: vi.fn(),
  snapshot: vi.fn(),
  agent: vi.fn(),
}));

vi.mock("../../backend/src/lib/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => h.user) },
    impersonationSession: { findUnique: vi.fn(async () => h.impersonation) },
  },
}));
vi.mock("../../backend/src/lib/audit", () => ({ writeAuditLog: h.audit, reqMeta: () => ({}) }));
vi.mock("../../backend/src/services/ops-snapshot.service", () => ({ buildOpsSnapshot: h.snapshot }));
vi.mock("../../backend/src/lib/anthropic", () => ({ runAgentDetailed: h.agent }));

const SECRET = process.env.JWT_SECRET as string;
const token = (claims: object = {}, secret = SECRET) =>
  jwt.sign({ sub: "admin-1", role: "ADMIN", jti: "jti-1", ...claims }, secret, { expiresIn: "5m" });

let server: Server | undefined;

// Fresh module graph per test so the route's in-memory rate limiter starts empty.
async function startApp() {
  vi.resetModules();
  const express = (await import("express")).default;
  const { default: opsRoutes } = await import("../../backend/src/routes/ops.routes");
  const { denyUndeclared } = await import("../../backend/src/middleware/permissions.middleware");
  const app = express();
  app.use(express.json());
  app.use("/api/ops", opsRoutes);
  app.use(denyUndeclared);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, bearer?: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: body === undefined || method === "GET" ? undefined : JSON.stringify(body),
    });
  return { call, routes: opsRoutes };
}

const chatBody = { messages: [{ role: "user", content: "hello" }] };

beforeEach(() => {
  h.user = { id: "admin-1", isBanned: false, deletedAt: null };
  h.impersonation = null;
  h.snapshot.mockResolvedValue(sampleSnapshot());
  h.agent.mockResolvedValue({ text: "ok", model: "m", stopReason: "end_turn", inputTokens: 1, outputTokens: 1 });
});
afterEach(async () => {
  await new Promise((r) => (server ? server.close(() => r(undefined)) : r(undefined)));
  server = undefined;
});

describe("ops routes — who can call them", () => {
  const endpoints: [string, string, unknown][] = [
    ["GET", "/api/ops/snapshot", undefined],
    ["POST", "/api/ops/chat", chatBody],
    ["POST", "/api/ops/briefing", {}],
  ];

  it.each(endpoints)("%s %s without a token → 401", async (method, path, body) => {
    const { call } = await startApp();
    expect((await call(method, path, undefined, body)).status).toBe(401);
  });

  it.each(endpoints)("%s %s with a wrong-secret token → 401", async (method, path, body) => {
    const { call } = await startApp();
    expect((await call(method, path, token({}, "some-other-secret"), body)).status).toBe(401);
  });

  it.each(["SEEKER", "MENTOR"])("%s role is refused with 403 on every endpoint", async (role) => {
    const { call } = await startApp();
    expect((await call("GET", "/api/ops/snapshot", token({ role }))).status).toBe(403);
    expect((await call("POST", "/api/ops/chat", token({ role }), chatBody)).status).toBe(403);
    expect((await call("POST", "/api/ops/briefing", token({ role }), {})).status).toBe(403);
    expect(h.snapshot).not.toHaveBeenCalled();
    expect(h.agent).not.toHaveBeenCalled();
  });

  it("an impersonated session carrying an ADMIN role is refused and the attempt is audited", async () => {
    h.impersonation = { expiresAt: new Date(Date.now() + 60_000), endedAt: null };
    const { call } = await startApp();
    const t = token({ impersonating: true, impersonatedBy: "real-admin" });
    expect((await call("GET", "/api/ops/snapshot", t)).status).toBe(403);
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "IMPERSONATION_BLOCKED_ADMIN_ROUTE" }));
    expect(h.snapshot).not.toHaveBeenCalled();
  });

  it("a banned admin is refused (403) and a deleted admin is refused (410)", async () => {
    const { call } = await startApp();
    h.user = { id: "admin-1", isBanned: true, deletedAt: null };
    expect((await call("GET", "/api/ops/snapshot", token())).status).toBe(403);
    h.user = { id: "admin-1", isBanned: false, deletedAt: new Date() };
    expect((await call("GET", "/api/ops/snapshot", token())).status).toBe(410);
  });

  it("a real admin gets the snapshot and a chat answer", async () => {
    const { call } = await startApp();
    const snap = await call("GET", "/api/ops/snapshot", token());
    expect(snap.status).toBe(200);
    expect((await snap.json()).snapshot.users.total).toBe(120);
    const chat = await call("POST", "/api/ops/chat", token(), chatBody);
    expect(chat.status).toBe(200);
    expect((await chat.json()).text).toBe("ok");
    const briefing = await call("POST", "/api/ops/briefing", token(), {});
    expect(briefing.status).toBe(200);
    expect((await briefing.json()).sections).toHaveLength(4);
  });

  it("rejects an invalid chat body with 400 before spending a Claude call", async () => {
    const { call } = await startApp();
    expect((await call("POST", "/api/ops/chat", token(), { messages: [] })).status).toBe(400);
    expect(h.agent).not.toHaveBeenCalled();
  });
});

describe("ops routes — read-only surface and limits", () => {
  it("registers only GET /snapshot, POST /chat and POST /briefing (no write verbs, no other paths)", async () => {
    const { routes } = await startApp();
    const registered = (routes as any).stack
      .filter((l: any) => l.route)
      .flatMap((l: any) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`))
      .sort();
    expect(registered).toEqual(["GET /snapshot", "POST /briefing", "POST /chat"]);
  });

  it.each([
    ["PUT", "/api/ops/chat"],
    ["PATCH", "/api/ops/snapshot"],
    ["PUT", "/api/ops/briefing"],
    ["GET", "/api/ops/briefing"],
    ["DELETE", "/api/ops/snapshot"],
    ["POST", "/api/ops/snapshot"],
  ])("%s %s is not served", async (method, path) => {
    const { call } = await startApp();
    const res = await call(method, path, token(), chatBody);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it("rate-limits chat to 15 requests per minute (429 on the 16th)", async () => {
    const { call } = await startApp();
    const statuses: number[] = [];
    for (let i = 0; i < 16; i++) statuses.push((await call("POST", "/api/ops/chat", token(), chatBody)).status);
    expect(statuses.slice(0, 15).every((s) => s === 200)).toBe(true);
    expect(statuses[15]).toBe(429);
    expect(h.agent).toHaveBeenCalledTimes(15);
  });
});
