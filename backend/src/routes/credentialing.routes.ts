/**
 * /api/credentialing — the mentor ladder (credentialing_v2). Mentor-facing
 * routes plus mentee-facing ratings/incident/escalation. Admin routes live
 * in admin-monetization.routes.ts.
 */

import rateLimit from "express-rate-limit";
import { z } from "zod";
import { createSecureRouter, Permission } from "../middleware/permissions.middleware";
import { requireFlag } from "../middleware/feature-flag.middleware";
import type { AuthRequest } from "../middleware/auth.middleware";
import { handle, parse, clientIp } from "../lib/http";
import * as cred from "../services/credentialing/credentialing.service";
import * as quality from "../services/credentialing/quality.service";
import { DISCLAIMER } from "../config/monetization";

const router = createSecureRouter();
// Abuse brake on safety reports (the service also caps reports per person per day).
const incidentLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: { error: "Too many reports. If someone is in danger, use Escalate or call 911." },
});
const flag = requireFlag("credentialing_v2");
const mentorish = ["MENTOR", "SEEKER"]; // seekers may apply (graduate → mentor)

router.get("/ladder", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => cred.getLadder(req.auth!.sub)));

router.post("/apply", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => {
  await cred.submitApplication(req.auth!.sub, parse(z.object({ statement: z.string().max(5000) }), req.body).statement);
  return { ok: true };
}));

router.post("/interview", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => {
  await cred.requestInterview(req.auth!.sub, parse(z.object({ preferredTimes: z.string().min(3).max(500) }), req.body).preferredTimes);
  return { ok: true };
}));

router.post("/identity/start", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => cred.startIdentityVerification(req.auth!.sub)));

/** Dev/staging only (mock provider) — 404s with a real provider. */
router.post("/identity/mock-complete", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => {
  const body = parse(z.object({ sessionId: z.string().min(5).max(100), passed: z.boolean() }), req.body);
  await cred.completeMockIdentity(req.auth!.sub, body.sessionId, body.passed);
  return { ok: true };
}));

router.get("/agreements/:key", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => cred.getAgreement(String(req.params.key))));

router.post("/agreements/:key/sign", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => {
  const key = parse(z.enum(["mentor_agreement", "code_of_conduct"]), req.params.key);
  const body = parse(z.object({ signedName: z.string().min(2).max(200), version: z.string().min(1).max(50) }), req.body);
  await cred.signAgreement(req.auth!.sub, key, body.signedName, body.version, clientIp(req), req.headers["user-agent"]);
  return { ok: true };
}));

router.post("/background-check/consent", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => {
  const body = parse(
    z.object({ signedName: z.string().min(2).max(200), disclosureVersion: z.string().min(1).max(50), disclosureAccepted: z.literal(true), authorizationAccepted: z.literal(true) }),
    req.body
  );
  return cred.consentToBackgroundCheck(req.auth!.sub, { signedName: body.signedName, disclosureVersion: body.disclosureVersion, ip: clientIp(req), userAgent: req.headers["user-agent"] });
}));

router.get("/training", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => ({ modules: await cred.listTraining(req.auth!.sub) })));
router.get("/training/:key", Permission.role(mentorish), flag, handle(async (req: AuthRequest) => cred.getModule(String(req.params.key))));
router.post("/training/:key/submit", Permission.role(mentorish), flag, handle(async (req: AuthRequest) =>
  cred.submitQuiz(req.auth!.sub, String(req.params.key), parse(z.object({ answers: z.record(z.number().int().min(0).max(20)) }), req.body).answers)
));

router.get("/credentials", Permission.role(["MENTOR"]), flag, handle(async (req: AuthRequest) => ({ credentials: await cred.listMyCredentials(req.auth!.sub) })));
router.post("/credentials", Permission.role(["MENTOR"]), flag, handle(async (req: AuthRequest) => {
  const body = parse(
    z.object({
      credentialType: z.string().min(2).max(60),
      issuingBody: z.string().min(2).max(200),
      credentialNumber: z.string().min(2).max(100),
      state: z.string().length(2).optional(),
      expiresAt: z.string().datetime(),
    }),
    req.body
  );
  return cred.addExternalCredential(req.auth!.sub, { ...body, expiresAt: new Date(body.expiresAt) });
}));
router.get("/credentials/:id/document-url", Permission.role(["MENTOR"]), flag, handle(async (req: AuthRequest) =>
  cred.credentialDocumentUrl({ userId: req.auth!.sub, isAdmin: false }, String(req.params.id), "owner view")
));

// ── Mentee-facing quality endpoints ───────────────────────────────────────────

router.get("/ratings/due", Permission.role(["SEEKER"]), flag, handle(async (req: AuthRequest) => ({ due: await quality.dueRatings(req.auth!.sub) })));
router.post("/ratings", Permission.role(["SEEKER"]), flag, handle(async (req: AuthRequest) => {
  await quality.submitRating(req.auth!.sub, parse(z.object({ matchId: z.string().min(1), week: z.number().int(), score: z.number().int(), comment: z.string().max(1000).optional() }), req.body));
  return { ok: true };
}));

router.post("/incidents", Permission.role(["SEEKER"], incidentLimiter), flag, handle(async (req: AuthRequest) =>
  quality.reportIncident(req.auth!.sub, parse(z.object({ mentorId: z.string().min(1), matchId: z.string().min(1), category: z.string(), description: z.string().min(10).max(4000) }), req.body))
));

/** Crisis escalation is safety-critical: available regardless of feature flags. */
router.post("/escalate", Permission.auth(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ matchId: z.string().min(1), note: z.string().max(1000).default("") }), req.body);
  return { ...(await quality.escalateCrisis(req.auth!.sub, body.matchId, body.note)), disclaimer: DISCLAIMER };
}));

export default router;
