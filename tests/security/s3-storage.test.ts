import { afterEach, describe, expect, it } from "vitest";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { S3DocumentStorage } from "../../backend/src/lib/s3-document-storage";

const r2 = {
  bucket: "ma-credentials",
  region: "auto",
  endpoint: "https://0123456789abcdef.r2.cloudflarestorage.com",
  accessKeyId: "AKIAFAKEFAKEFAKE",
  secretAccessKey: "fake-secret-fake-secret-fake-secret",
  keyPrefix: "prod/",
};

function fakeClient(objects = new Map<string, { body: Buffer; contentType: string }>()) {
  const sent: unknown[] = [];
  return {
    sent,
    objects,
    async send(cmd: any) {
      sent.push(cmd);
      if (cmd instanceof PutObjectCommand) {
        objects.set(cmd.input.Key!, { body: cmd.input.Body as Buffer, contentType: cmd.input.ContentType! });
        return {};
      }
      if (cmd instanceof GetObjectCommand) {
        const o = objects.get(cmd.input.Key!);
        if (!o) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
        return { ContentType: o.contentType, Body: { transformToByteArray: async () => new Uint8Array(o.body) } };
      }
      throw new Error("unexpected command");
    },
  };
}

describe("S3/R2 document storage", () => {
  it("stores privately under the key prefix and reads back the bytes and type", async () => {
    const client = fakeClient();
    const s = new S3DocumentStorage(r2, client as any);
    await s.put("credentials/u1/a.pdf", Buffer.from("%PDF-1.7"), "application/pdf");
    const put = client.sent[0] as PutObjectCommand;
    expect(put.input).toMatchObject({ Bucket: "ma-credentials", Key: "prod/credentials/u1/a.pdf", ContentType: "application/pdf" });
    expect(put.input).not.toHaveProperty("ACL"); // never public
    expect(put.input).not.toHaveProperty("ServerSideEncryption"); // R2 rejects the header
    expect(await s.get("credentials/u1/a.pdf")).toEqual({ body: Buffer.from("%PDF-1.7"), contentType: "application/pdf" });
  });

  it("returns null for a missing object", async () => {
    expect(await new S3DocumentStorage(r2, fakeClient() as any).get("credentials/u1/none.pdf")).toBeNull();
  });

  it("sends server-side encryption on AWS when configured", async () => {
    const client = fakeClient();
    await new S3DocumentStorage({ ...r2, endpoint: undefined, region: "us-east-1", sse: "AES256" }, client as any).put("credentials/u1/b.png", Buffer.from("x"), "image/png");
    expect((client.sent[0] as PutObjectCommand).input.ServerSideEncryption).toBe("AES256");
  });

  it("rejects keys that could escape the prefix", async () => {
    const s = new S3DocumentStorage(r2, fakeClient() as any);
    await expect(s.put("../other-env/x.pdf", Buffer.from("x"), "application/pdf")).rejects.toThrow(/Invalid storage key/);
    await expect(s.signedUrl("credentials/../../x.pdf", 60)).rejects.toThrow(/Invalid storage key/);
  });

  it("presigns a short-lived, download-only GET URL (SigV4, computed offline)", async () => {
    const url = new URL(await new S3DocumentStorage(r2).signedUrl("credentials/u1/a.pdf", 300));
    expect(url.host).toBe("0123456789abcdef.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/ma-credentials/prod/credentials/u1/a.pdf");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("response-content-disposition")).toBe("attachment");
    expect(url.searchParams.get("X-Amz-Credential")).not.toContain("fake-secret");
  });
});

describe("storage selection from env", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("DOCUMENT_STORAGE=s3 builds the S3 adapter and insists on credentials", async () => {
    process.env.S3_BUCKET = "b";
    process.env.S3_ACCESS_KEY_ID = "k";
    delete process.env.S3_SECRET_ACCESS_KEY;
    expect(() => S3DocumentStorage.fromEnv()).toThrow(/S3_SECRET_ACCESS_KEY/);
    process.env.S3_SECRET_ACCESS_KEY = "s";
    process.env.S3_SSE = "bogus";
    expect(() => S3DocumentStorage.fromEnv()).toThrow(/S3_SSE/);
    delete process.env.S3_SSE;
    expect(S3DocumentStorage.fromEnv()).toBeInstanceOf(S3DocumentStorage);
  });
});
