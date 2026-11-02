import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ create: vi.fn(), ctor: vi.fn() }));

vi.mock("@anthropic-ai/sdk", () => ({
  default: class FakeAnthropic {
    messages = { create: h.create };
    constructor(opts: unknown) {
      h.ctor(opts);
    }
  },
}));

const response = {
  model: "claude-test",
  stop_reason: "end_turn",
  usage: { input_tokens: 111, output_tokens: 22 },
  content: [
    { type: "text", text: " First " },
    { type: "tool_use", id: "x", name: "ignored", input: {} },
    { type: "text", text: "Second " },
  ],
};

beforeEach(() => {
  vi.resetModules();
  h.create.mockReset();
  h.create.mockResolvedValue(response);
  vi.stubEnv("ANTHROPIC_API_KEY", "test-key-not-real");
});

describe("runAgentDetailed", () => {
  it("returns joined text blocks only, plus model, usage and stop reason", async () => {
    const { runAgentDetailed } = await import("../../backend/src/lib/anthropic");
    const out = await runAgentDetailed({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(out).toEqual({
      text: "First \nSecond",
      model: "claude-test",
      stopReason: "end_turn",
      inputTokens: 111,
      outputTokens: 22,
    });
  });

  it("never sends tools to the model (the Ops Manager has no write-capable tools)", async () => {
    const { runAgentDetailed } = await import("../../backend/src/lib/anthropic");
    await runAgentDetailed({ system: "sys", messages: [{ role: "user", content: "hi" }], maxTokens: 321 });
    const params = h.create.mock.calls[0][0];
    expect(params).not.toHaveProperty("tools");
    expect(params).not.toHaveProperty("tool_choice");
    expect(params.max_tokens).toBe(321);
    expect(params.system).toBe("sys");
  });

  it("surfaces truncation via the stop reason", async () => {
    h.create.mockResolvedValue({ ...response, stop_reason: "max_tokens" });
    const { runAgentDetailed } = await import("../../backend/src/lib/anthropic");
    expect((await runAgentDetailed({ system: "s", messages: [{ role: "user", content: "q" }] })).stopReason).toBe("max_tokens");
  });

  it("throws a clear error when the API key is missing (without echoing any secret)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    const { runAgentDetailed } = await import("../../backend/src/lib/anthropic");
    await expect(runAgentDetailed({ system: "s", messages: [{ role: "user", content: "q" }] })).rejects.toThrow(
      "Missing ANTHROPIC_API_KEY environment variable."
    );
  });
});

describe("runAgent (existing behaviour must not change)", () => {
  it("still returns just the trimmed, joined text string", async () => {
    const { runAgent } = await import("../../backend/src/lib/anthropic");
    await expect(runAgent({ system: "s", messages: [{ role: "user", content: "q" }] })).resolves.toBe("First \nSecond");
  });
});
