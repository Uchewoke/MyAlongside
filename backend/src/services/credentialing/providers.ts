/**
 * Vendor adapters for credentialing. Each has a mock for dev/test.
 *
 *   IDENTITY_PROVIDER         = mock | stripe        (Stripe Identity)
 *   BACKGROUND_CHECK_PROVIDER = mock | checkr | manual
 *
 * Mocks refuse to run in production unless ALLOW_MOCK_PROVIDERS=true, so a
 * missing env var can never silently "verify" a real mentor.
 *
 * We store ONLY vendor ids + status. No SSNs, DOBs, document images or
 * report contents ever pass through or get stored by this app — candidates
 * enter those directly on the vendor's hosted flow.
 */

import crypto from "crypto";
import { getStripe, FRONTEND_URL } from "../../lib/stripe";
import { timingSafeEqualStr } from "../../lib/secure-crypto";

// ── Identity ──────────────────────────────────────────────────────────────────

export interface IdentitySession {
  sessionId: string;
  url: string;
}

export interface IdentityProvider {
  name: string;
  createSession(userId: string): Promise<IdentitySession>;
}

class MockIdentityProvider implements IdentityProvider {
  name = "mock";
  async createSession(userId: string): Promise<IdentitySession> {
    const sessionId = `mock_vs_${crypto.randomBytes(8).toString("hex")}`;
    // The dev "vendor" page is the ladder view with a button that calls the mock completion endpoint.
    return { sessionId, url: `${FRONTEND_URL}/mentor/ladder?mockIdentity=${sessionId}&u=${encodeURIComponent(userId)}` };
  }
}

/** Results arrive via identity.verification_session.* webhooks (see credentialing.service). */
class StripeIdentityProvider implements IdentityProvider {
  name = "stripe";
  async createSession(userId: string): Promise<IdentitySession> {
    const vs = await getStripe().identity.verificationSessions.create({
      type: "document",
      metadata: { userId },
      options: { document: { require_matching_selfie: true } },
      return_url: `${FRONTEND_URL}/mentor/ladder?identity=returned`,
    });
    if (!vs.url) throw new Error("Stripe Identity did not return a URL.");
    return { sessionId: vs.id, url: vs.url };
  }
}

// ── Background checks ─────────────────────────────────────────────────────────

export type BackgroundResult = "PENDING" | "CLEAR" | "CONSIDER" | "SUSPENDED" | "CANCELED";

export interface BackgroundCheckInvite {
  candidateId: string;
  reportId?: string;
  invitationUrl?: string;
}

export interface BackgroundWebhookEvent {
  eventId: string;
  candidateId?: string;
  reportId: string;
  result: BackgroundResult;
}

export interface BackgroundCheckProvider {
  name: string;
  invite(user: { id: string; email: string }): Promise<BackgroundCheckInvite>;
  /** Verify + parse a vendor webhook; null when the signature is invalid or the event is irrelevant. */
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): BackgroundWebhookEvent | null;
}

class MockBackgroundCheckProvider implements BackgroundCheckProvider {
  name = "mock";
  async invite(user: { id: string }): Promise<BackgroundCheckInvite> {
    const id = crypto.randomBytes(6).toString("hex");
    return { candidateId: `mock_cand_${id}`, reportId: `mock_rpt_${id}` };
  }
  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): BackgroundWebhookEvent | null {
    // No built-in default: a public fallback string would let anyone who has
    // read this file mark checks CLEAR wherever mocks are enabled (e.g. staging).
    const secret = process.env.MOCK_BACKGROUND_WEBHOOK_SECRET;
    const sig = headers["x-mock-signature"];
    if (!secret || secret.length < 16 || typeof sig !== "string" || !timingSafeEqualStr(sig, secret)) return null;
    const body = JSON.parse(rawBody.toString("utf8"));
    return { eventId: body.id, reportId: body.reportId, result: body.result };
  }
}

/**
 * Checkr (https://docs.checkr.com). Candidate + hosted invitation; results
 * via `report.completed` / `report.suspended` webhooks signed with
 * HMAC-SHA256(api key) in X-Checkr-Signature.
 * VERIFY these endpoints/fields against the current Checkr docs and your
 * account's package slug before go-live.
 */
class CheckrBackgroundCheckProvider implements BackgroundCheckProvider {
  name = "checkr";
  private apiKey = process.env.CHECKR_API_KEY ?? "";
  private pkg = process.env.CHECKR_PACKAGE ?? "";
  private base = process.env.CHECKR_API_BASE ?? "https://api.checkr.com/v1";

  private async call(pathname: string, body: Record<string, unknown>) {
    if (!this.apiKey || !this.pkg) throw new Error("CHECKR_API_KEY and CHECKR_PACKAGE must be set.");
    const res = await fetch(`${this.base}${pathname}`, {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${this.apiKey}:`).toString("base64")}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Checkr ${pathname} failed: ${res.status}`);
    return res.json() as Promise<any>;
  }

  async invite(user: { id: string; email: string }): Promise<BackgroundCheckInvite> {
    // Only email + our opaque id go to the vendor; the candidate enters
    // everything else (name, DOB, SSN) on Checkr's hosted form.
    const candidate = await this.call("/candidates", { email: user.email, custom_id: user.id });
    const invitation = await this.call("/invitations", { candidate_id: candidate.id, package: this.pkg });
    return { candidateId: candidate.id, invitationUrl: invitation.invitation_url };
  }

  parseWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): BackgroundWebhookEvent | null {
    const sig = headers["x-checkr-signature"];
    if (typeof sig !== "string" || !this.apiKey) return null;
    const expected = crypto.createHmac("sha256", this.apiKey).update(rawBody).digest("hex");
    if (!timingSafeEqualStr(sig, expected)) return null;
    const body = JSON.parse(rawBody.toString("utf8"));
    const report = body?.data?.object;
    if (!report?.id || !["report.completed", "report.suspended", "report.canceled"].includes(body.type)) return null;
    const result: BackgroundResult =
      body.type === "report.suspended" ? "SUSPENDED" : body.type === "report.canceled" ? "CANCELED" : report.result === "clear" || report.status === "clear" ? "CLEAR" : "CONSIDER";
    return { eventId: body.id, candidateId: report.candidate_id, reportId: report.id, result };
  }
}

/**
 * Manual: the team runs checks outside the app (e.g. through a consumer
 * reporting agency). Consent is still recorded here; an admin then marks the
 * "background_check" step Pass/Fail from the credentialing queue. Fail routes
 * the check into the existing pre-adverse / final-adverse flow.
 */
class ManualBackgroundCheckProvider implements BackgroundCheckProvider {
  name = "manual";
  async invite(): Promise<BackgroundCheckInvite> {
    return { candidateId: `manual_${crypto.randomBytes(6).toString("hex")}` };
  }
  parseWebhook(): BackgroundWebhookEvent | null {
    return null;
  }
}

// ── Factories ─────────────────────────────────────────────────────────────────

function assertMockAllowed(kind: string) {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_MOCK_PROVIDERS !== "true") {
    throw new Error(`${kind} provider is "mock" in production. Set a real provider (or ALLOW_MOCK_PROVIDERS=true for staging).`);
  }
}

let identityOverride: IdentityProvider | null = null;
let backgroundOverride: BackgroundCheckProvider | null = null;

export function setProvidersForTests(p: { identity?: IdentityProvider; background?: BackgroundCheckProvider }) {
  identityOverride = p.identity ?? identityOverride;
  backgroundOverride = p.background ?? backgroundOverride;
}

export function getIdentityProvider(): IdentityProvider {
  if (identityOverride) return identityOverride;
  if (process.env.IDENTITY_PROVIDER === "stripe") return new StripeIdentityProvider();
  assertMockAllowed("Identity");
  return new MockIdentityProvider();
}

export function getBackgroundCheckProvider(): BackgroundCheckProvider {
  if (backgroundOverride) return backgroundOverride;
  if (process.env.BACKGROUND_CHECK_PROVIDER === "checkr") return new CheckrBackgroundCheckProvider();
  if (process.env.BACKGROUND_CHECK_PROVIDER === "manual") return new ManualBackgroundCheckProvider();
  assertMockAllowed("Background check");
  return new MockBackgroundCheckProvider();
}

export function isManualBackgroundCheck(): boolean {
  return !backgroundOverride && process.env.BACKGROUND_CHECK_PROVIDER === "manual";
}

export function isMockIdentity(): boolean {
  return getIdentityProvider().name === "mock";
}
