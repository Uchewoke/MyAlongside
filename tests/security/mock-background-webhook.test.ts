import { afterEach, describe, expect, it } from "vitest";
import { getBackgroundCheckProvider } from "../../backend/src/services/credentialing/providers";

// Review #10: the mock background-check webhook must not accept a public default secret.
const body = Buffer.from(JSON.stringify({ id: "evt_1", reportId: "mock_rpt_abc", result: "CLEAR" }));
const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("mock background-check webhook", () => {
  it("rejects the old public default secret when none is configured", () => {
    delete process.env.MOCK_BACKGROUND_WEBHOOK_SECRET;
    expect(getBackgroundCheckProvider().parseWebhook(body, { "x-mock-signature": "dev-mock-secret" })).toBeNull();
  });

  it("rejects a too-short configured secret, and wrong or missing signatures", () => {
    process.env.MOCK_BACKGROUND_WEBHOOK_SECRET = "short";
    expect(getBackgroundCheckProvider().parseWebhook(body, { "x-mock-signature": "short" })).toBeNull();
    process.env.MOCK_BACKGROUND_WEBHOOK_SECRET = "a-long-random-staging-secret";
    expect(getBackgroundCheckProvider().parseWebhook(body, { "x-mock-signature": "a-long-random-staging-secreT" })).toBeNull();
    expect(getBackgroundCheckProvider().parseWebhook(body, {})).toBeNull();
  });

  it("accepts the configured secret", () => {
    process.env.MOCK_BACKGROUND_WEBHOOK_SECRET = "a-long-random-staging-secret";
    expect(getBackgroundCheckProvider().parseWebhook(body, { "x-mock-signature": "a-long-random-staging-secret" })).toMatchObject({ result: "CLEAR", reportId: "mock_rpt_abc" });
  });
});
