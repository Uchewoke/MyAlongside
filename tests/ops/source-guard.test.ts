import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Tripwire: if someone later adds a write, a raw query, or a read of the Message /
// CheckIn tables to the Operations Manager, these tests fail.
const root = (p: string) => fileURLToPath(new URL(`../../${p}`, import.meta.url));

const OPS_BACKEND_FILES = [
  "backend/src/services/ops-snapshot.service.ts",
  "backend/src/services/ops-briefing.service.ts",
  "backend/src/controllers/ops.controller.ts",
  "backend/src/lib/ops-manager.ts",
  "backend/src/routes/ops.routes.ts",
];

/** Source with comments removed, so a comment saying "never touch CheckIn" doesn't trip the guard. */
function code(path: string): string {
  return readFileSync(root(path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s\/\/.*$/gm, "");
}

describe("Operations Manager source guard", () => {
  it.each(OPS_BACKEND_FILES)("%s never references the Message, CheckIn or Conversation tables", (file) => {
    expect(code(file)).not.toMatch(/\b(checkIns?|CheckIn|prisma\.message|prisma\.conversation|weeklySynthesis|seekerProfile)\b/i);
  });

  it.each(OPS_BACKEND_FILES)("%s contains no database write or raw-SQL calls", (file) => {
    expect(code(file)).not.toMatch(
      /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(|\$executeRaw|\$queryRaw|\$transaction/
    );
  });

  it("only the snapshot service imports Prisma (controller, persona and routes cannot query directly)", () => {
    for (const file of OPS_BACKEND_FILES.filter((f) => !f.includes("ops-snapshot"))) {
      expect(code(file)).not.toMatch(/lib\/prisma|@prisma\/client/);
    }
  });

  it("the Claude wrapper never defines tools for the model", () => {
    expect(code("backend/src/lib/anthropic.ts")).not.toMatch(/\btools\b|tool_choice/);
  });

  it("ops routes use admin-only permissions on every route", () => {
    const routes = code("backend/src/routes/ops.routes.ts");
    const declared = routes.match(/router\.(get|post|put|patch|delete)\(/g) ?? [];
    expect(declared).toHaveLength(3);
    expect(routes.match(/Permission\.admin\(/g) ?? []).toHaveLength(3);
    expect(routes).not.toMatch(/Permission\.(public|auth|role)\(/);
  });

  it("the ops router is mounted under /api/ops", () => {
    expect(code("backend/src/index.ts")).toMatch(/app\.use\("\/api\/ops",\s*opsRoutes\)/);
  });
});
