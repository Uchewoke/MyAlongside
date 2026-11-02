import { describe, expect, it, vi } from "vitest";

vi.mock("../../backend/src/lib/prisma", () => ({ prisma: {} }));
vi.mock("../../backend/src/lib/audit", () => ({ writeAuditLog: vi.fn(), reqMeta: () => ({}) }));

import { createSecureRouter, denyUndeclared, Permission } from "../../backend/src/middleware/permissions.middleware";

const handler = () => undefined;

describe("deny-by-default routing (the guarantee the ops routes rely on)", () => {
  it("refuses to register a route that has no Permission declaration", () => {
    const router = createSecureRouter();
    expect(() => router.get("/oops", handler as any)).toThrow(/Deny-by-default violation/);
    expect(() => router.post("/oops", handler as any)).toThrow(/Deny-by-default violation/);
  });

  it("registers a route that declares a Permission", () => {
    const router = createSecureRouter();
    expect(() => router.get("/fine", Permission.admin(), handler as any)).not.toThrow();
  });

  it("the final safety net answers 403 for a request that never ran a permission check", () => {
    const res: any = { status: vi.fn(() => res), json: vi.fn() };
    const next = vi.fn();
    denyUndeclared({} as any, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("lets a request through once a permission was declared", () => {
    const next = vi.fn();
    denyUndeclared({ permissionDeclared: true } as any, {} as any, next);
    expect(next).toHaveBeenCalled();
  });
});
