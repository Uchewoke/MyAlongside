import fs from "node:fs";
import { describe, expect, it } from "vitest";

const conf = fs
  .readFileSync(new URL("../../backend/deploy/nginx/api.myalongside.com.conf", import.meta.url), "utf8")
  .replace(/^\s*#.*$/gm, "");
const https = conf.slice(conf.indexOf("listen 443"));

const headersIn = (block: string) =>
  Object.fromEntries([...block.matchAll(/proxy_set_header\s+(\S+)\s+([^;]+);/g)].map((m) => [m[1], m[2]]));

const locationPattern = /location\s+([^{]+?)\s*\{([^}]*)\}/g;
const serverHeaders = headersIn(https.replace(locationPattern, ""));
const proxied = [...https.matchAll(locationPattern)].filter((m) => m[2].includes("proxy_pass"));

// Express trusts one proxy hop (trust proxy = 1), so Nginx must overwrite the
// address on every route, or clients can choose their own IP.
describe("Nginx overwrites the client's claimed address on every API route", () => {
  it("finds the proxied routes", () => {
    expect(proxied.map((m) => m[1])).toEqual(expect.arrayContaining(["/", "= /health", "= /api/stripe/webhook"]));
  });

  it.each(proxied.map((m) => [m[1], m[2]]))("location %s", (_name, body) => {
    // Nginx's rule: server-level headers are inherited only if the location sets none.
    const own = headersIn(body);
    const effective = Object.keys(own).length ? own : serverHeaders;
    expect(effective).toMatchObject({
      "X-Forwarded-For": "$remote_addr",
      "X-Real-IP": "$remote_addr",
      "X-Forwarded-Proto": "$scheme",
      Host: "$host",
    });
  });

  it("the main route keeps upstream keepalive (HTTP/1.1 with an empty Connection header)", () => {
    const body = proxied.find((m) => m[1] === "/")![2];
    const own = headersIn(body);
    expect((Object.keys(own).length ? own : serverHeaders).Connection).toBe('""');
    expect(body).toMatch(/proxy_http_version 1\.1;/);
  });
});
