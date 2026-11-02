import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getAdminSession: vi.fn() }));

// `server-only` throws when imported outside a Next server bundle; stub it.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/admin-auth", () => ({ getAdminSession: h.getAdminSession }));
vi.mock("@/components/OpsManager", () => ({ OpsManager: () => null }));

import { GET as snapshotGET } from "../../apps/admin/src/app/api/ops/snapshot/route";
import { POST as chatPOST } from "../../apps/admin/src/app/api/ops/chat/route";
import { POST as briefingPOST } from "../../apps/admin/src/app/api/ops/briefing/route";
import OperationsPage from "../../apps/admin/src/app/operations/page";

const HOST = "admin.example.test";
const SESSION = { token: "jwt-for-backend-only", user: { id: "a1", name: "Admin", role: "ADMIN" } };
const fetchMock = vi.fn();

function chatRequest(init: { origin?: string | null; body?: string } = {}) {
  const headers: Record<string, string> = { host: HOST, "content-type": "application/json" };
  if (init.origin !== null) headers.origin = init.origin ?? `https://${HOST}`;
  return new NextRequest(`https://${HOST}/api/ops/chat`, {
    method: "POST",
    headers,
    body: init.body ?? JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ text: "backend answer" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  h.getAdminSession.mockResolvedValue(SESSION);
});

describe("POST /api/ops/chat (admin proxy)", () => {
  it("rejects a request with no Origin header (CSRF) without calling the backend", async () => {
    const res = await chatPOST(chatRequest({ origin: null }));
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-site Origin without calling the backend", async () => {
    const res = await chatPOST(chatRequest({ origin: "https://evil.example" }));
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 401 with no admin session and never calls the backend", async () => {
    h.getAdminSession.mockResolvedValue(null);
    const res = await chatPOST(chatRequest());
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 400 for a non-JSON body", async () => {
    const res = await chatPOST(chatRequest({ body: "not json" }));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards the body to the backend with the server-side bearer token and returns the answer", async () => {
    const res = await chatPOST(chatRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "backend answer" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/ops\/chat$/);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${SESSION.token}`);
    expect(JSON.parse(init.body)).toEqual({ messages: [{ role: "user", content: "hi" }] });
  });

  it("passes backend errors (e.g. 429 rate limit) through with their status", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "Too many requests." }), { status: 429 }));
    const res = await chatPOST(chatRequest());
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "Too many requests." });
  });

  it("never leaks the backend JWT to the browser", async () => {
    const res = await chatPOST(chatRequest());
    expect(JSON.stringify(await res.json())).not.toContain(SESSION.token);
    expect(JSON.stringify([...res.headers.entries()])).not.toContain(SESSION.token);
  });
});

describe("POST /api/ops/briefing (admin proxy)", () => {
  const briefingRequest = (origin: string | null = `https://${HOST}`) => {
    const headers: Record<string, string> = { host: HOST, "content-type": "application/json" };
    if (origin !== null) headers.origin = origin;
    return new NextRequest(`https://${HOST}/api/ops/briefing`, { method: "POST", headers, body: "{}" });
  };

  it("rejects missing and cross-site Origin without calling the backend", async () => {
    expect((await briefingPOST(briefingRequest(null))).status).toBe(403);
    expect((await briefingPOST(briefingRequest("https://evil.example"))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 401 with no admin session", async () => {
    h.getAdminSession.mockResolvedValue(null);
    expect((await briefingPOST(briefingRequest())).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards to the backend briefing endpoint with the server-side bearer token", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ sections: [] }), { status: 200 }));
    const res = await briefingPOST(briefingRequest());
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/ops\/briefing$/);
    expect(init.headers.Authorization).toBe(`Bearer ${SESSION.token}`);
    expect(JSON.stringify(await res.json())).not.toContain(SESSION.token);
  });
});

describe("GET /api/ops/snapshot (admin proxy)", () => {
  it("returns 401 with no admin session and never calls the backend", async () => {
    h.getAdminSession.mockResolvedValue(null);
    const res = await snapshotGET();
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches the backend snapshot with the bearer token and no caching", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ snapshot: { ok: true } }), { status: 200 }));
    const res = await snapshotGET();
    expect(await res.json()).toEqual({ snapshot: { ok: true } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/ops\/snapshot$/);
    expect(init.headers.Authorization).toBe(`Bearer ${SESSION.token}`);
    expect(init.cache).toBe("no-store");
    expect(init.method).toBeUndefined(); // plain GET
  });
});

describe("/operations page", () => {
  it("redirects to /login when there is no admin session", async () => {
    h.getAdminSession.mockResolvedValue(null);
    // Next's real redirect() throws an error whose digest carries the target URL.
    await expect(OperationsPage()).rejects.toMatchObject({ digest: expect.stringContaining("/login") });
  });

  it("renders for a signed-in admin", async () => {
    await expect(OperationsPage()).resolves.toBeTruthy();
  });
});
