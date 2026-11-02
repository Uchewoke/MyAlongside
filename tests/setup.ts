import { vi } from "vitest";

// Fake, test-only values. The suite never reads real .env files and never talks to
// a real database, Claude, or Stripe: every external dependency is mocked.
process.env.JWT_SECRET = "test-jwt-secret-not-a-real-secret";
process.env.JWT_REFRESH_SECRET = "test-jwt-refresh-secret-not-real";
process.env.ADMIN_SERVICE_TOKEN = "test-admin-service-token";
delete process.env.ANTHROPIC_API_KEY;

// Safety net: tests may only talk to this machine. Anything else (Anthropic, Stripe,
// a database over HTTP...) fails loudly instead of silently leaving the computer.
const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input as any, init);
  return Promise.reject(new Error(`Network access blocked in tests: ${url.origin}`));
});
