import fs from "node:fs";
import { expect, it } from "vitest";
import { MAX_DOCUMENT_BYTES } from "../../backend/src/lib/document-storage";

const conf = fs.readFileSync(new URL("../../backend/deploy/nginx/api.myalongside.com.conf", import.meta.url), "utf8");

it("Nginx lets through credential documents up to the app's limit, and only on that route", () => {
  const block = conf.match(/location ~ (\S+) \{([^}]*client_max_body_size (\d+)m;[^}]*)\}/);
  expect(block).not.toBeNull();
  const [, pattern, body, megabytes] = block!;
  expect(Number(megabytes) * 1024 * 1024).toBe(MAX_DOCUMENT_BYTES);
  expect("/api/credentialing/credentials/abc123/document").toMatch(new RegExp(pattern));
  expect("/api/credentialing/credentials/abc123").not.toMatch(new RegExp(pattern));
  // Must overwrite, not pass through, whatever address the client claims.
  expect(body).toMatch(/proxy_set_header X-Forwarded-For\s+\$remote_addr;/);
  expect(conf.match(/client_max_body_size \d/g)).toHaveLength(2);
  expect(conf).toMatch(/client_max_body_size 256k;/);
});
