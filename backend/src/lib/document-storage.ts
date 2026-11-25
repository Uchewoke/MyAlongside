/**
 * Private document storage for credential uploads.
 *
 * DOCUMENT_STORAGE selects the adapter:
 *   local (default) — files on local disk OUTSIDE the web root
 *                     (CREDENTIAL_STORAGE_DIR), served only through short-lived
 *                     HMAC-signed URLs (`/api/files/<token>`). Fine for one VM.
 *   s3              — any S3-compatible bucket: AWS S3 or Cloudflare R2. Objects
 *                     are private; browsers get 5-minute presigned GET URLs.
 *                     Required once more than one API instance runs.
 * Nothing here is ever publicly listable.
 */

import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { hmacSign, timingSafeEqualStr } from "./secure-crypto";
import { S3DocumentStorage } from "./s3-document-storage";

export interface DocumentStorage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Buffer; contentType: string } | null>;
  /** Short-lived URL a browser can open. */
  signedUrl(key: string, ttlSeconds: number): Promise<string>;
}

export const ALLOWED_DOCUMENT_TYPES = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

function signingKey(): string {
  const k = process.env.FILE_URL_SIGNING_KEY;
  if (!k || k.length < 32) throw new Error("FILE_URL_SIGNING_KEY must be set (32+ random chars).");
  return k;
}

export function signFileToken(key: string, ttlSeconds: number, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ k: key, e: Math.floor(now / 1000) + ttlSeconds })).toString("base64url");
  return `${payload}.${hmacSign(signingKey(), payload)}`;
}

export function verifyFileToken(token: string, now = Date.now()): string | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  if (!timingSafeEqualStr(sig, hmacSign(signingKey(), payload))) return null;
  try {
    const { k, e } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof k !== "string" || typeof e !== "number" || e * 1000 < now) return null;
    return k;
  } catch {
    return null;
  }
}

/** Keys are server-generated; reject anything that could escape the storage dir. */
export function safeKey(key: string): string {
  if (!/^[a-zA-Z0-9/_-]+(\.[a-z0-9]+)?$/.test(key) || key.includes("..")) throw new Error("Invalid storage key.");
  return key;
}

export class LocalPrivateStorage implements DocumentStorage {
  constructor(private root: string, private apiBaseUrl: string) {}

  private file(key: string) {
    return path.join(this.root, safeKey(key));
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    const f = this.file(key);
    await fs.mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
    await fs.writeFile(f, body, { mode: 0o600 });
    await fs.writeFile(`${f}.meta`, JSON.stringify({ contentType }), { mode: 0o600 });
  }

  async get(key: string) {
    try {
      const f = this.file(key);
      const [body, meta] = await Promise.all([fs.readFile(f), fs.readFile(`${f}.meta`, "utf8")]);
      return { body, contentType: JSON.parse(meta).contentType as string };
    } catch {
      return null;
    }
  }

  async signedUrl(key: string, ttlSeconds: number): Promise<string> {
    return `${this.apiBaseUrl}/api/files/${signFileToken(safeKey(key), ttlSeconds)}`;
  }
}

let storage: DocumentStorage | null = null;

export function getDocumentStorage(): DocumentStorage {
  if (storage) return storage;
  if (process.env.DOCUMENT_STORAGE === "s3") {
    storage = S3DocumentStorage.fromEnv();
    return storage;
  }
  const root = process.env.CREDENTIAL_STORAGE_DIR ?? path.resolve(process.cwd(), ".private-storage");
  storage = new LocalPrivateStorage(root, process.env.API_BASE_URL ?? "http://localhost:4000");
  return storage;
}

export function setDocumentStorageForTests(s: DocumentStorage): void {
  storage = s;
}

export function newDocumentKey(userId: string, ext: string): string {
  return `credentials/${userId.replace(/[^a-zA-Z0-9_-]/g, "")}/${crypto.randomUUID()}.${ext}`;
}
