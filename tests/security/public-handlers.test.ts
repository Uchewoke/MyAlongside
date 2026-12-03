import { afterEach, describe, expect, it } from "vitest";

// Review #2: unconfigured providers/keys on PUBLIC routes must produce an error
// response — an unhandled rejection in an Express 4 async handler exits Node.
function fakeRes() {
  const res: any = { statusCode: 200, body: undefined, headersSent: false };
  res.status = (c: number) => ((res.statusCode = c), res);
  res.json = (b: unknown) => ((res.body = b), (res.headersSent = true), res);
  res.setHeader = () => res;
  res.send = () => ((res.headersSent = true), res);
  return res;
}

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("public raw-body handlers never crash the process", () => {
  it("background-check webhook with no provider configured in production → 503, not a throw", async () => {
    process.env.NODE_ENV = "production";
    delete process.env.BACKGROUND_CHECK_PROVIDER;
    delete process.env.ALLOW_MOCK_PROVIDERS;
    const { backgroundCheckWebhook } = await import("../../backend/src/controllers/raw-body.controller");
    const res = fakeRes();
    await expect(backgroundCheckWebhook({ body: Buffer.from("{}"), headers: {} } as any, res)).resolves.toBeUndefined();
    expect(res.statusCode).toBe(503);
  });

  it("signed-file route with no signing key → 503, not a throw", async () => {
    delete process.env.FILE_URL_SIGNING_KEY;
    const { serveSignedFile } = await import("../../backend/src/controllers/raw-body.controller");
    const res = fakeRes();
    await expect(serveSignedFile({ params: { token: "x.y" } } as any, res)).resolves.toBeUndefined();
    expect(res.statusCode).toBe(503);
  });

  it("a bad token with a configured key is still a plain 403", async () => {
    process.env.FILE_URL_SIGNING_KEY = "a-signing-key-that-is-at-least-32-characters";
    const { serveSignedFile } = await import("../../backend/src/controllers/raw-body.controller");
    const res = fakeRes();
    await serveSignedFile({ params: { token: "x.y" } } as any, res);
    expect(res.statusCode).toBe(403);
  });
});
