import { beforeEach, describe, expect, it, vi } from "vitest";
import { sampleSnapshot } from "../helpers/ops-fixtures";

const h = vi.hoisted(() => ({
  agent: vi.fn(),
  audit: vi.fn(),
  snapshot: vi.fn(),
}));

vi.mock("../../backend/src/lib/anthropic", () => ({ runAgentDetailed: h.agent }));
vi.mock("../../backend/src/lib/audit", () => ({ writeAuditLog: h.audit, reqMeta: () => ({ ipAddress: "203.0.113.9" }) }));
vi.mock("../../backend/src/services/ops-snapshot.service", () => ({ buildOpsSnapshot: h.snapshot }));

import { chatWithOps, getOpsBriefing, getOpsSnapshot } from "../../backend/src/controllers/ops.controller";

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  return res;
}

const req = (body: unknown): any => ({ auth: { sub: "admin-1" }, body, headers: {}, socket: {} });
const ok = (over: object = {}) => ({
  text: "Answer text SECRET-ANSWER",
  model: "claude-test",
  stopReason: "end_turn",
  inputTokens: 100,
  outputTokens: 40,
  ...over,
});

beforeEach(() => {
  h.snapshot.mockResolvedValue(sampleSnapshot());
  h.agent.mockResolvedValue(ok());
});

describe("POST /chat — validation", () => {
  const bad: [string, unknown][] = [
    ["missing body", undefined],
    ["empty messages", { messages: [] }],
    ["unknown role", { messages: [{ role: "system", content: "hi" }] }],
    ["blank content", { messages: [{ role: "user", content: "   " }] }],
    ["over-long content", { messages: [{ role: "user", content: "x".repeat(4001) }] }],
    ["too many turns", { messages: Array.from({ length: 31 }, () => ({ role: "user", content: "hi" })) }],
  ];

  it.each(bad)("rejects %s with 400 and spends no Claude call", async (_label, body) => {
    const res = mockRes();
    await chatWithOps(req(body), res);
    expect(res.statusCode).toBe(400);
    expect(h.agent).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
  });
});

describe("POST /chat — behaviour", () => {
  const body = { messages: [{ role: "user", content: "Any safety concerns? SECRET-QUESTION" }] };

  it("grounds the model in a fresh snapshot and passes the conversation through", async () => {
    const res = mockRes();
    await chatWithOps(req(body), res);
    const args = h.agent.mock.calls[0][0];
    expect(args.system).toContain(JSON.stringify(sampleSnapshot()));
    expect(args.messages).toEqual(body.messages);
    expect(res.body).toEqual({ text: "Answer text SECRET-ANSWER", snapshotAt: "2026-10-28T12:00:00.000Z", truncated: false });
  });

  it("flags truncated answers when the model hit max_tokens", async () => {
    h.agent.mockResolvedValue(ok({ stopReason: "max_tokens" }));
    const res = mockRes();
    await chatWithOps(req(body), res);
    expect(res.body.truncated).toBe(true);
  });

  it("audits who used it and what it cost — never the question or answer text", async () => {
    await chatWithOps(req(body), mockRes());
    expect(h.audit).toHaveBeenCalledTimes(1);
    const entry = h.audit.mock.calls[0][0];
    expect(entry).toMatchObject({
      userId: "admin-1",
      action: "OPS_CHAT",
      metadata: { model: "claude-test", stopReason: "end_turn", inputTokens: 100, outputTokens: 40, turns: 1 },
    });
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("SECRET-QUESTION");
    expect(serialized).not.toContain("SECRET-ANSWER");
  });

  it("returns a generic 500 and leaks no internal error text when Claude fails", async () => {
    h.agent.mockRejectedValue(new Error("Missing ANTHROPIC_API_KEY environment variable. (internal detail)"));
    const res = mockRes();
    await chatWithOps(req(body), res);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/ANTHROPIC|internal detail/);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("returns a generic 500 when the snapshot cannot be built", async () => {
    h.snapshot.mockRejectedValue(new Error("connection string postgres://user:pw@host/db"));
    const res = mockRes();
    await chatWithOps(req(body), res);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("postgres://");
    expect(h.agent).not.toHaveBeenCalled();
  });
});

describe("GET /snapshot", () => {
  it("returns the snapshot and writes an audit entry", async () => {
    const res = mockRes();
    await getOpsSnapshot(req(undefined), res);
    expect(res.body).toEqual({ snapshot: sampleSnapshot() });
    expect(h.audit.mock.calls[0][0]).toMatchObject({ userId: "admin-1", action: "OPS_SNAPSHOT_VIEWED" });
  });

  it("returns a generic 500 on failure", async () => {
    h.snapshot.mockRejectedValue(new Error("db exploded at host.internal"));
    const res = mockRes();
    await getOpsSnapshot(req(undefined), res);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("host.internal");
  });
});

describe("POST /briefing", () => {
  const recs = [
    { title: "Review reports", why: "2 are open.", where: "Reports" },
    { title: "Contact applicants", why: "5 qualified.", where: "Mentor Leads" },
    { title: "Decide role change", why: "1 pending.", where: "Users" },
  ];

  it("returns the four built sections plus Claude's three recommendations", async () => {
    h.agent.mockResolvedValue(ok({ text: JSON.stringify(recs) }));
    const res = mockRes();
    await getOpsBriefing(req({}), res);
    expect(res.body.sections.map((s: any) => s.key)).toEqual(["users", "recruitment", "revenue", "growth"]);
    expect(res.body.recommendations).toEqual(recs);
    expect(res.body.recommendationsSource).toBe("claude");
  });

  it("grounds the recommendation request in the snapshot and sends no tools or revenue guesses", async () => {
    h.agent.mockResolvedValue(ok({ text: JSON.stringify(recs) }));
    await getOpsBriefing(req({}), mockRes());
    const args = h.agent.mock.calls[0][0];
    expect(args.system).toContain(JSON.stringify(sampleSnapshot()));
    expect(args.system).toMatch(/exactly THREE/);
    expect(args.system).toMatch(/revenue or subscription figures/);
  });

  it("falls back to rule-based recommendations when Claude returns something malformed", async () => {
    h.agent.mockResolvedValue(ok({ text: "Sure! Here are some ideas..." }));
    const res = mockRes();
    await getOpsBriefing(req({}), res);
    expect(res.body.recommendationsSource).toBe("rules");
    expect(res.body.recommendations).toHaveLength(3);
    expect(res.body.recommendations[0].where).toBe("Reports");
  });

  it("falls back to rules (still 200) when Claude is down, and the sections are unaffected", async () => {
    h.agent.mockRejectedValue(new Error("Missing ANTHROPIC_API_KEY environment variable."));
    const res = mockRes();
    await getOpsBriefing(req({}), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.recommendationsSource).toBe("rules");
    expect(res.body.sections).toHaveLength(4);
    expect(JSON.stringify(res.body)).not.toContain("ANTHROPIC");
  });

  it("audits the briefing with source and token usage only", async () => {
    h.agent.mockResolvedValue(ok({ text: JSON.stringify(recs) }));
    await getOpsBriefing(req({}), mockRes());
    const entry = h.audit.mock.calls[0][0];
    expect(entry).toMatchObject({
      userId: "admin-1",
      action: "OPS_BRIEFING",
      metadata: { recommendationsSource: "claude", model: "claude-test", inputTokens: 100, outputTokens: 40 },
    });
    expect(JSON.stringify(entry)).not.toContain("Review reports");
  });

  it("returns a generic 500 when the snapshot cannot be built", async () => {
    h.snapshot.mockRejectedValue(new Error("postgres://user:pw@host/db refused"));
    const res = mockRes();
    await getOpsBriefing(req({}), res);
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("postgres://");
    expect(h.agent).not.toHaveBeenCalled();
  });
});
