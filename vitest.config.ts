import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Tests live in a top-level tests/ folder (not inside backend/src or the Next apps)
// so neither `tsc` for the backend nor `next build` ever compiles them.
export default defineConfig({
  resolve: {
    alias: [
      // The backend pins its own (older) copy of the Anthropic SDK. Resolve every import,
      // including vi.mock() calls, to that copy so a mock always intercepts the real import.
      { find: /^@anthropic-ai\/sdk$/, replacement: here("./backend/node_modules/@anthropic-ai/sdk/index.mjs") },
      // Mirrors the "@/*" path alias used by apps/admin.
      { find: /^@\//, replacement: here("./apps/admin/src/") },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    clearMocks: true,
    // The first import of the Express/auth chain is slow on cold start.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
