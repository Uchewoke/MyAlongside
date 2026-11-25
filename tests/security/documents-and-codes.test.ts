import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

beforeAll(() => {
  process.env.FILE_URL_SIGNING_KEY = "test-signing-key-that-is-at-least-32-characters";
  process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
});

describe("private document URLs", () => {
  it("a signed token resolves to its key until it expires", async () => {
    const { signFileToken, verifyFileToken } = await import("../../backend/src/lib/document-storage");
    const t = signFileToken("credentials/u1/a.pdf", 300, 1_000_000);
    expect(verifyFileToken(t, 1_000_000 + 299_000)).toBe("credentials/u1/a.pdf");
    expect(verifyFileToken(t, 1_000_000 + 301_000)).toBeNull();
  });

  it("rejects a tampered key or signature", async () => {
    const { signFileToken, verifyFileToken } = await import("../../backend/src/lib/document-storage");
    const t = signFileToken("credentials/u1/a.pdf", 300);
    const [, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ k: "credentials/u2/b.pdf", e: 9_999_999_999 })).toString("base64url");
    expect(verifyFileToken(`${forged}.${sig}`)).toBeNull();
    expect(verifyFileToken(`${t}x`)).toBeNull();
  });

  it("storage refuses keys that could escape its directory", async () => {
    const { LocalPrivateStorage } = await import("../../backend/src/lib/document-storage");
    const s = new LocalPrivateStorage(path.join(os.tmpdir(), "ma-test-storage"), "http://localhost:4000");
    await expect(s.put("../../etc/passwd", Buffer.from("x"), "text/plain")).rejects.toThrow(/Invalid storage key/);
    await expect(s.signedUrl("a/../b.pdf", 60)).rejects.toThrow(/Invalid storage key/);
  });
});

describe("codes and encrypted fields", () => {
  it("round-trips encrypted values and detects tampering", async () => {
    const { encryptField, decryptField } = await import("../../backend/src/lib/secure-crypto");
    const enc = encryptField("CPS-123456");
    expect(enc).not.toContain("123456");
    expect(decryptField(enc)).toBe("CPS-123456");
    const parts = enc.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptField(parts.join(":"))).toThrow();
  });

  it("generates unambiguous codes and normalizes input", async () => {
    const { generateCode, normalizeCode } = await import("../../backend/src/lib/secure-crypto");
    const code = generateCode("GIFT");
    expect(code).toMatch(/^GIFT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(normalizeCode(" gift-ab cd ")).toBe("GIFT-ABCD");
  });
});
