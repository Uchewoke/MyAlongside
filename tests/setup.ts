import { vi } from "vitest";

// Fake, test-only values. The suite never reads real .env files and never talks to
// a real database, Claude, or Stripe: every external dependency is mocked.
process.env.JWT_SECRET = "test-jwt-secret-not-a-real-secret";
process.env.JWT_REFRESH_SECRET = "test-jwt-refresh-secret-not-real";
process.env.ADMIN_SERVICE_TOKEN = "test-admin-service-token";
delete process.env.ANTHROPIC_API_KEY;

// Safety net: modules load the repo's .env with override:false, so pre-setting
// these here guarantees no test can ever pick up a real database URL, Stripe
// key or email key — even if a vi.mock() misses. DB integration tests opt in
// with a localhost-only MONETIZATION_TEST_DATABASE_URL.
const testDb = process.env.MONETIZATION_TEST_DATABASE_URL;
if (testDb && !["127.0.0.1", "localhost"].includes(new URL(testDb).hostname)) {
  throw new Error("MONETIZATION_TEST_DATABASE_URL must point at localhost.");
}
process.env.DATABASE_URL = testDb ?? "postgresql://no-db:no-db@127.0.0.1:1/never-used";
process.env.STRIPE_SECRET_KEY = "sk_test_fake_never_used";
process.env.RESEND_API_KEY = "";

// Safety net: tests may only talk to this machine. Anything else (Anthropic, Stripe,
// a database over HTTP...) fails loudly instead of silently leaving the computer.
const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") return realFetch(input as any, init);
  return Promise.reject(new Error(`Network access blocked in tests: ${url.origin}`));
});
