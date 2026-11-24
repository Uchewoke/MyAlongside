/**
 * /api/admin/monetization — admin console APIs for pricing, payouts and
 * credentialing. Every route is Permission.admin() (MFA-backed admin
 * session); money-moving and flag/config changes also require step-up MFA.
 * These stay available while flags are off so admins can prepare a launch.
 */

import type { Response } from "express";
import { z } from "zod";
import { createSecureRouter, Permission } from "../middleware/permissions.middleware";
import { requireStepUp } from "../middleware/stepup.middleware";
import type { AuthRequest } from "../middleware/auth.middleware";
import { handle, parse } from "../lib/http";
import { withRls, adminCtx } from "../lib/rls";
import { FEATURE_FLAGS } from "../config/monetization";
import * as catalog from "../services/admin/catalog-admin.service";
import { monetizationMetrics } from "../services/admin/monetization-metrics.service";
import { reviewScholarship } from "../services/billing/billing.service";
import * as cred from "../services/credentialing/credentialing.service";
import * as quality from "../services/credentialing/quality.service";
import * as payouts from "../services/payouts/payouts.service";
import { adminAdjustment } from "../services/payouts/earnings.service";
import { LADDER_STEPS } from "../services/credentialing/ladder";

const router = createSecureRouter();
const admin = () => Permission.admin();
const adminStepUp = () => Permission.admin(requireStepUp());
const id = (req: AuthRequest) => req.auth!.sub;
const param = (req: AuthRequest, name: string) => String(req.params[name]);

// ── Overview ──────────────────────────────────────────────────────────────────

router.get("/metrics", admin(), handle(async (req: AuthRequest) => monetizationMetrics(id(req))));
router.get("/settings", admin(), handle(async (req: AuthRequest) => catalog.getSettings(id(req))));
router.put("/flags/:flag", adminStepUp(), handle(async (req: AuthRequest) => {
  const flag = parse(z.enum(FEATURE_FLAGS), req.params.flag);
  await catalog.setFlag(id(req), flag, parse(z.object({ enabled: z.boolean() }), req.body).enabled);
  return { ok: true };
}));
router.put("/config", adminStepUp(), handle(async (req: AuthRequest) => {
  await catalog.setConfigOverride(id(req), parse(z.record(z.unknown()), req.body));
  return { ok: true };
}));

// ── Plans & prices ────────────────────────────────────────────────────────────

router.get("/catalog", admin(), handle(async (req: AuthRequest) => ({ plans: await catalog.getCatalog(id(req)) })));
router.put("/plans/:code", admin(), handle(async (req: AuthRequest) => {
  await catalog.updatePlan(id(req), param(req, "code"), parse(z.object({ name: z.string().min(2).max(80).optional(), description: z.string().max(500).optional(), active: z.boolean().optional() }), req.body));
  return { ok: true };
}));
router.post("/prices", adminStepUp(), handle(async (req: AuthRequest) =>
  catalog.createPrice(
    id(req),
    parse(
      z.object({
        plan: z.enum(["COMPANION", "GUIDE", "JOURNEY_PASS"]),
        kind: z.enum(["SUBSCRIPTION", "GIFT", "PASS"]),
        amountCents: z.number().int(),
        interval: z.enum(["MONTH", "YEAR", "ONE_TIME"]),
        label: z.string().min(2).max(80),
        months: z.number().int().min(1).max(12).optional(),
        durationDays: z.number().int().min(1).max(366).optional(),
        pickable: z.boolean().optional(),
        isDefault: z.boolean().optional(),
        replacesLookupKey: z.string().optional(),
      }),
      req.body
    )
  )
));
router.put("/prices/:lookupKey/active", adminStepUp(), handle(async (req: AuthRequest) => {
  await catalog.setPriceActive(id(req), param(req, "lookupKey"), parse(z.object({ active: z.boolean() }), req.body).active);
  return { ok: true };
}));

// ── Sponsors, gifts, scholarships ─────────────────────────────────────────────

router.get("/sponsors", admin(), handle(async (req: AuthRequest) => ({ sponsors: await catalog.listSponsors(id(req)) })));
router.post("/sponsors", admin(), handle(async (req: AuthRequest) =>
  catalog.createSponsor(id(req), parse(z.object({ name: z.string().min(2).max(200), kind: z.enum(["attorney", "mediator", "church", "employer", "eap", "hr", "other"]), contactEmail: z.string().email().optional() }), req.body))
));
router.post("/sponsors/:id/report-token", admin(), handle(async (req: AuthRequest) => catalog.rotateSponsorToken(id(req), param(req, "id"))));
router.post("/sponsors/:id/codes", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ code: z.string().max(40).optional(), planCode: z.enum(["COMPANION", "GUIDE"]), monthsGranted: z.number().int(), seatCount: z.number().int(), expiresAt: z.string().datetime() }), req.body);
  return catalog.createSponsorCode(id(req), param(req, "id"), { ...body, expiresAt: new Date(body.expiresAt) });
}));
router.put("/sponsor-codes/:id", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ active: z.boolean().optional(), seatCount: z.number().int().optional(), expiresAt: z.string().datetime().optional() }), req.body);
  await catalog.updateSponsorCode(id(req), param(req, "id"), { ...body, expiresAt: body.expiresAt ? new Date(body.expiresAt) : undefined });
  return { ok: true };
}));
router.get("/gifts", admin(), handle(async (req: AuthRequest) => ({ gifts: await catalog.listGifts(id(req)) })));
router.get("/scholarships", admin(), handle(async (req: AuthRequest) => catalog.scholarshipOverview(id(req))));
router.post("/scholarships/:id/:decision", admin(), handle(async (req: AuthRequest) => {
  const decision = parse(z.enum(["approve", "deny"]), req.params.decision);
  await reviewScholarship(id(req), param(req, "id"), decision === "approve" ? "APPROVED" : "DENIED");
  return { ok: true };
}));
router.post("/pool/adjust", adminStepUp(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ amountCents: z.number().int(), note: z.string().max(300) }), req.body);
  await catalog.adjustPool(id(req), body.amountCents, body.note);
  return { ok: true };
}));

// ── Credentialing ─────────────────────────────────────────────────────────────

router.get("/credentialing/queue", admin(), handle(async (req: AuthRequest) => cred.adminCredentialQueue(id(req))));
router.get("/credentialing/steps", admin(), handle(async () => ({ steps: LADDER_STEPS })));
router.get("/credentialing/mentors/:userId", admin(), handle(async (req: AuthRequest) => {
  const userId = param(req, "userId");
  const [ladder, extra] = await Promise.all([
    cred.getLadder(userId),
    withRls(adminCtx(id(req)), async (tx) => ({
      profile: await tx.mentorCredentialProfile.findUnique({ where: { userId } }),
      credentials: (await tx.externalCredential.findMany({ where: { userId }, orderBy: { createdAt: "desc" } })).map((c: any) => ({ ...c, credentialNumberEnc: undefined, documentKey: undefined, hasDocument: Boolean(c.documentKey) })),
      signatures: await tx.agreementSignature.findMany({ where: { userId }, orderBy: { signedAt: "desc" } }),
      user: await tx.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, role: true } }),
    })),
  ]);
  return { ladder, ...extra };
}));
router.post("/credentialing/steps", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ userId: z.string().min(1), key: z.string(), status: z.enum(["PENDING", "PASSED", "FAILED"]), notes: z.string().max(1000).optional() }), req.body);
  await cred.adminSetStep(id(req), body.userId, body.key as any, body.status, body.notes);
  return { ok: true };
}));
router.post("/credentialing/grant", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ userId: z.string().min(1), level: z.union([z.literal(1), z.literal(2), z.literal(3)]) }), req.body);
  await cred.grantLevel(id(req), body.userId, body.level);
  return { ok: true };
}));
router.get("/credentialing/credentials/:id", admin(), handle(async (req: AuthRequest) => cred.adminGetCredential(id(req), param(req, "id"))));
router.post("/credentialing/credentials/:id/document-url", admin(), handle(async (req: AuthRequest) =>
  cred.credentialDocumentUrl({ userId: id(req), isAdmin: true }, param(req, "id"), parse(z.object({ reason: z.string().min(5).max(300) }), req.body).reason)
));
router.post("/credentialing/credentials/:id/review", admin(), handle(async (req: AuthRequest) => {
  await cred.adminReviewCredential(id(req), param(req, "id"), parse(z.object({ verified: z.boolean(), checklist: z.record(z.boolean()), reason: z.string().max(500).optional() }), req.body));
  return { ok: true };
}));
router.get("/credentialing/expirations", admin(), handle(async (req: AuthRequest) =>
  withRls(adminCtx(id(req)), async (tx) => ({
    expiring: (await tx.externalCredential.findMany({ where: { status: "VERIFIED", expiresAt: { lte: new Date(Date.now() + 60 * 86_400_000) } }, orderBy: { expiresAt: "asc" } })).map((c: any) => ({ id: c.id, userId: c.userId, credentialType: c.credentialType, expiresAt: c.expiresAt, remindersSent: c.remindersSent })),
    recertDue: await tx.mentorCredentialProfile.findMany({ where: { recertDueAt: { lte: new Date(Date.now() + 30 * 86_400_000) } }, orderBy: { recertDueAt: "asc" } }),
  }))
));
router.post("/credentialing/background-checks/:id/:action", admin(), handle(async (req: AuthRequest) => {
  const action = parse(z.enum(["pre-adverse", "final-adverse", "clear"]), req.params.action);
  if (action === "pre-adverse") await cred.adminPreAdverseAction(id(req), param(req, "id"));
  else if (action === "final-adverse") await cred.adminFinalAdverseAction(id(req), param(req, "id"));
  else await cred.adminClearBackgroundCheck(id(req), param(req, "id"), parse(z.object({ note: z.string().min(5).max(300) }), req.body).note);
  return { ok: true };
}));

// ── Safety: incidents & conversation audits ───────────────────────────────────

router.get("/incidents", admin(), handle(async (req: AuthRequest) => ({ incidents: await quality.listIncidents(id(req)) })));
router.post("/incidents/:id", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ status: z.enum(["UNDER_REVIEW", "SUBSTANTIATED", "UNSUBSTANTIATED"]), notes: z.string().max(4000).optional() }), req.body);
  await quality.adminUpdateIncident(id(req), param(req, "id"), body.status, body.notes);
  return { ok: true };
}));
router.post("/mentors/:id/pause", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ paused: z.boolean(), reason: z.string().min(5).max(500) }), req.body);
  await quality.adminSetMentorPause(id(req), param(req, "id"), body.paused, body.reason);
  return { ok: true };
}));
router.get("/audits", admin(), handle(async (req: AuthRequest) => ({ audits: await quality.listAudits(id(req)) })));
router.post("/audits/sample", admin(), handle(async () => ({ created: await quality.sampleMonthlyAudits() })));
router.post("/audits/supervisor", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ mentorId: z.string().min(1), conversationId: z.string().min(1), slot: z.union([z.literal(1), z.literal(2)]) }), req.body);
  return quality.requestSupervisorReview(id(req), body.mentorId, body.conversationId, body.slot);
}));
router.post("/audits/:id/read", admin(), handle(async (req: AuthRequest) =>
  quality.readAuditedConversation(id(req), param(req, "id"), parse(z.object({ reason: z.string().max(500) }), req.body).reason)
));
router.post("/audits/:id/outcome", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ outcome: z.enum(["pass", "concern", "fail"]), notes: z.string().max(2000).optional() }), req.body);
  await quality.recordAuditOutcome(id(req), param(req, "id"), body.outcome, body.notes);
  return { ok: true };
}));

// ── Payouts ───────────────────────────────────────────────────────────────────

router.get("/payouts/batches", admin(), handle(async (req: AuthRequest) => ({ batches: await payouts.listBatches(id(req)) })));
router.post("/payouts/batches", admin(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ periodMonth: z.string().regex(/^\d{4}-\d{2}$/) }), req.body);
  return payouts.createBatch(body.periodMonth, id(req));
}));
router.get("/payouts/batches/:id", admin(), handle(async (req: AuthRequest) => payouts.getBatch(id(req), param(req, "id"))));
router.post("/payouts/batches/:id/approve", adminStepUp(), handle(async (req: AuthRequest) => {
  await payouts.approveBatch(id(req), param(req, "id"));
  return { ok: true };
}));
router.post("/payouts/batches/:id/execute", adminStepUp(), handle(async (req: AuthRequest) => payouts.executeBatch(id(req), param(req, "id"))));
router.post("/payouts/batches/:id/cancel", admin(), handle(async (req: AuthRequest) => {
  await payouts.cancelBatch(id(req), param(req, "id"));
  return { ok: true };
}));
router.get("/payouts/batches/:id/csv", admin(), async (req: AuthRequest, res: Response) => {
  try {
    const csv = await payouts.batchCsv(id(req), param(req, "id"));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="payout-batch-${param(req, "id")}.csv"`);
    res.send(csv);
  } catch (err) {
    const e = err as { status?: number; message: string };
    res.status(e.status && e.status < 500 ? e.status : 500).json({ error: e.status && e.status < 500 ? e.message : "Export failed." });
  }
});
router.post("/payouts/adjustments", adminStepUp(), handle(async (req: AuthRequest) => {
  const body = parse(z.object({ mentorId: z.string().min(1), amountCents: z.number().int(), reason: z.string().max(500) }), req.body);
  return adminAdjustment(id(req), body.mentorId, body.amountCents, body.reason);
}));
router.get("/payouts/earnings/:mentorId", admin(), handle(async (req: AuthRequest) =>
  withRls(adminCtx(id(req)), async (tx) => ({ events: await tx.earningEvent.findMany({ where: { mentorId: param(req, "mentorId") }, orderBy: { createdAt: "desc" }, take: 300 }) }))
));

export default router;
