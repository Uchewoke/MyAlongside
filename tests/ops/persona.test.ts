import { describe, expect, it } from "vitest";
import { AGENTS, AGENT_ORDER } from "../../backend/src/lib/agents";
import { opsSystemPrompt } from "../../backend/src/lib/ops-manager";
import { sampleSnapshot } from "../helpers/ops-fixtures";

describe("Operations Manager persona", () => {
  const snapshot = sampleSnapshot();
  const prompt = opsSystemPrompt(snapshot);

  it("embeds the live snapshot as JSON", () => {
    expect(prompt).toContain(JSON.stringify(snapshot));
  });

  it("states it is read-only and cannot take actions", () => {
    expect(prompt).toMatch(/READ-ONLY/);
    expect(prompt).toMatch(/cannot\s+change any data/i);
  });

  it("tells the model to treat unavailable metrics as unavailable and never estimate", () => {
    expect(prompt).toMatch(/"available": false/);
    expect(prompt).toMatch(/UNAVAILABLE/);
    expect(prompt).toMatch(/never estimate/i);
  });

  it("tells the model it cannot see messages or check-in notes", () => {
    expect(prompt).toMatch(/cannot see them/i);
  });

  it("keeps the MyAlongside safety rules from COMPANY_CONTEXT", () => {
    expect(prompt).toContain("988");
    expect(prompt).toMatch(/NOT professional mental-health care/i);
  });

  it("is not registered as a marketing agent (existing 12-agent behaviour unchanged)", () => {
    expect(AGENT_ORDER).toHaveLength(12);
    expect(Object.keys(AGENTS)).toHaveLength(12);
    expect(Object.keys(AGENTS)).not.toContain("ops");
  });
});
