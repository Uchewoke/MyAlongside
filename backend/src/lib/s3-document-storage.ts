/**
 * S3-compatible private document storage (AWS S3 or Cloudflare R2).
 *
 * Env (DOCUMENT_STORAGE=s3):
 *   S3_BUCKET              bucket name (private — block all public access)
 *   S3_REGION              AWS region, or "auto" for R2
 *   S3_ENDPOINT            R2: https://<account-id>.r2.cloudflarestorage.com (omit for AWS)
 *   S3_ACCESS_KEY_ID       credentials scoped to this bucket only
 *   S3_SECRET_ACCESS_KEY
 *   S3_SSE                 optional: "AES256" or "aws:kms" (AWS). Leave unset for R2,
 *                          which encrypts at rest by default and rejects this header.
 *   S3_KEY_PREFIX          optional, e.g. "prod/" to share a bucket across envs
 *
 * Objects are never public. Browsers only ever get presigned GET URLs that
 * expire (5 minutes by default) and force a download.
 */

import { GetObjectCommand, PutObjectCommand, S3Client, type ServerSideEncryption } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { DocumentStorage } from "./document-storage";
import { safeKey } from "./document-storage";

export interface S3StorageOptions {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  sse?: ServerSideEncryption;
  keyPrefix?: string;
}

export class S3DocumentStorage implements DocumentStorage {
  readonly client: S3Client;

  constructor(private opts: S3StorageOptions, client?: S3Client) {
    this.client =
      client ??
      new S3Client({
        region: opts.region,
        endpoint: opts.endpoint,
        credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
        // R2 and most S3-compatible services want path-style when an endpoint is given.
        forcePathStyle: Boolean(opts.endpoint),
      });
  }

  static fromEnv(): S3DocumentStorage {
    const need = (name: string) => {
      const v = process.env[name];
      if (!v) throw new Error(`${name} must be set when DOCUMENT_STORAGE=s3.`);
      return v;
    };
    const sse = process.env.S3_SSE;
    if (sse && sse !== "AES256" && sse !== "aws:kms") throw new Error('S3_SSE must be "AES256" or "aws:kms".');
    return new S3DocumentStorage({
      bucket: need("S3_BUCKET"),
      region: process.env.S3_REGION ?? "auto",
      endpoint: process.env.S3_ENDPOINT || undefined,
      accessKeyId: need("S3_ACCESS_KEY_ID"),
      secretAccessKey: need("S3_SECRET_ACCESS_KEY"),
      sse: (sse as ServerSideEncryption) || undefined,
      keyPrefix: process.env.S3_KEY_PREFIX ?? "",
    });
  }

  private objectKey(key: string): string {
    return `${this.opts.keyPrefix ?? ""}${safeKey(key)}`;
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.opts.bucket,
        Key: this.objectKey(key),
        Body: body,
        ContentType: contentType,
        ...(this.opts.sse ? { ServerSideEncryption: this.opts.sse } : {}),
      })
    );
  }

  async get(key: string): Promise<{ body: Buffer; contentType: string } | null> {
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.opts.bucket, Key: this.objectKey(key) }));
      if (!res.Body) return null;
      const bytes = await res.Body.transformToByteArray();
      return { body: Buffer.from(bytes), contentType: res.ContentType ?? "application/octet-stream" };
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") return null;
      throw err;
    }
  }

  /** Presigned GET, computed locally (no network call). Forces download, never cached. */
  async signedUrl(key: string, ttlSeconds: number): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.opts.bucket,
        Key: this.objectKey(key),
        ResponseContentDisposition: "attachment",
        ResponseCacheControl: "no-store",
      }),
      { expiresIn: ttlSeconds }
    );
  }
}
