import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Review 2 #6: audit logs must record the proxy-verified client IP, not the
// client-controlled leftmost X-Forwarded-For entry.
let server: Server;
let base = "";

beforeAll(async () => {
  const express = (await import("express")).default;
  const { clientIp } = await import("../../backend/src/lib/http");
  const { reqMeta } = await import("../../backend/src/lib/audit");
  const app = express();
  app.set("trust proxy", 1); // same as backend/src/index.ts (one Nginx hop)
  app.get("/ip", (req, res) => res.json({ clientIp: clientIp(req), audit: reqMeta(req).ipAddress }));
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("client IP for audit logs", () => {
  it("ignores a spoofed leftmost X-Forwarded-For and uses the address our proxy appended", async () => {
    // Attacker sends "6.6.6.6"; Nginx appends the real address it saw.
    const res = await fetch(`${base}/ip`, { headers: { "X-Forwarded-For": "6.6.6.6, 203.0.113.7" } });
    expect(await res.json()).toEqual({ clientIp: "203.0.113.7", audit: "203.0.113.7" });
  });
});
