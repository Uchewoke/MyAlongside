/**
 * /api/billing — mentee pricing (pricing_v2). Every route 404s while the flag
 * is off, except the public catalog which reports the flag state.
 */

import rateLimit from "express-rate-limit";
import { z } from "zod";
import { createSecureRouter, Permission } from "../middleware/permissions.middleware";
import { requireFlag } from "../middleware/feature-flag.middleware";
import type { AuthRequest } from "../middleware/auth.middleware";
import { handle, parse, clientIp } from "../lib/http";
import { withRls, SYSTEM } from "../lib/rls";
import { isFeatureEnabled, getMonetizationConfig, getAllFlags } from "../lib/platform-settings";
import { sha256Hex } from "../lib/secure-crypto";
import { DISCLAIMER, MENTOR_LEVEL_NAMES } from "../config/monetization";
import { listPublicCatalog } from "../services/billing/catalog";
import { getUserEntitlements } from "../services/billing/entitlements";
import * as billing from "../services/billing/billing.service";
import * as live from "../services/billing/live-sessions.service";

const router = createSecureRouter();
const flag = requireFlag("pricing_v2");

// Code guessing protection: redemption and sponsor reports are tightly limited.
const codeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: { error: "Too many attempts. Please wait and try again." } });

const lookupKey = z.object({ lookupKey: z.string().min(3).max(80) });

// ── Public ────────────────────────────────────────────────────────────────────

router.get(
  "/catalog",
  Permission.public(),
  handle(async () => {
    const enabled = await isFeatureEnabled("pricing_v2");
    if (!enabled) return { enabled: false, plans: [], disclaimer: DISCLAIMER };
    const [plans, monthsGifted] = await withRls(SYSTEM, async (tx) => [await listPublicCatalog(tx), await billing.monthsGiftedInMonth(tx)] as const);
    return { enabled: true, plans, monthsGiftedThisMonth: monthsGifted, disclaimer: DISCLAIMER };
  })
);

/** Which features are live — lets the web app hide new navigation while flags are off. */
router.get("/features", Permission.public(), handle(async () => getAllFlags()));

/** Public mentor pay + ladder terms for /mentors/earn (always available; it's marketing copy). */
router.get(
  "/mentor-terms",
  Permission.public(),
  handle(async () => {
    const c = await getMonetizationConfig();
    return {
      payouts: {
        companionActiveMenteeCents: c.payouts.companionActiveMenteeCents,
        guideActiveMenteeCents: c.payouts.guideActiveMenteeCents,
        guideSessionCents: c.payouts.guideSessionCents,
        guideSessionMinMinutes: c.payouts.guideSessionMinMinutes,
        retentionBonusCents: c.payouts.retentionBonusCents,
        retentionConsecutiveMonths: c.payouts.retentionConsecutiveMonths,
        qualityBonusPercent: c.payouts.qualityBonusPercent,
        qualityMinRating: c.payouts.qualityMinRating,
        qualityMinRatings: c.payouts.qualityMinRatings,
        activeMinWeeks: c.payouts.activeMinWeeks,
        pendingDays: c.payouts.pendingDays,
        minPayoutCents: c.payouts.minPayoutCents,
        payoutDayOfMonth: c.payouts.payoutDayOfMonth,
        caps: c.payouts.caps,
      },
      credentialing: {
        quizPassPercent: c.credentialing.quizPassPercent,
        probationDays: c.credentialing.probationDays,
        level2MinMentoringHours: c.credentialing.level2MinMentoringHours,
        level2MinRating: c.credentialing.level2MinRating,
        level2MinRatings: c.credentialing.level2MinRatings,
        supervisorReviewsRequired: c.credentialing.supervisorReviewsRequired,
      },
      levels: MENTOR_LEVEL_NAMES,
      disclaimer: DISCLAIMER,
    };
  })
);

/** Sponsors see redemption COUNTS only — never who redeemed. */
router.get(
  "/sponsor-report",
  Permission.public(codeLimiter),
  flag,
  handle(async (req) => {
    const token = parse(z.object({ token: z.string().min(20).max(200) }), req.query).token;
    return withRls(SYSTEM, async (tx) => {
      const sponsor = await tx.sponsor.findUnique({ where: { reportTokenHash: sha256Hex(token) }, include: { codes: true } });
      if (!sponsor) throw Object.assign(new Error("Report not found."), { status: 404 });
      return {
        sponsor: sponsor.name,
        codes: sponsor.codes.map((c: any) => ({ code: c.code, seatCount: c.seatCount, seatsRedeemed: c.seatsUsed, expiresAt: c.expiresAt, active: c.active })),
      };
    });
  })
);

// ── Signed-in mentee ──────────────────────────────────────────────────────────

router.get("/me", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  const userId = req.auth!.sub;
  const [entitlements, summary] = await Promise.all([getUserEntitlements(userId), billing.getBillingSummary(userId)]);
  return { entitlements, ...summary };
}));

router.post("/checkout", Permission.auth(), flag, handle(async (req: AuthRequest) =>
  billing.createPlanCheckout(req.auth!.sub, parse(lookupKey, req.body).lookupKey)
));

router.post("/change-plan", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  await billing.changePlan(req.auth!.sub, parse(lookupKey, req.body).lookupKey, clientIp(req));
  return { ok: true };
}));

router.post("/gift/checkout", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  const body = parse(z.object({ months: z.union([z.literal(1), z.literal(3), z.literal(6)]), recipientEmail: z.string().email().max(254).optional() }), req.body);
  return billing.createGiftCheckout(req.auth!.sub, body.months, body.recipientEmail);
}));

router.get("/gifts", Permission.auth(), flag, handle(async (req: AuthRequest) => ({ gifts: await billing.listMyGifts(req.auth!.sub) })));

router.post("/donate", Permission.auth(), flag, handle(async (req: AuthRequest) =>
  billing.createDonationCheckout(req.auth!.sub, parse(z.object({ amountCents: z.number().int() }), req.body).amountCents)
));

router.post("/redeem", Permission.auth(codeLimiter), flag, handle(async (req: AuthRequest) =>
  billing.redeemCode(req.auth!.sub, parse(z.object({ code: z.string().min(4).max(64) }), req.body).code, clientIp(req))
));

router.post("/scholarships", Permission.auth(), flag, handle(async (req: AuthRequest) =>
  billing.requestScholarship(req.auth!.sub, parse(z.object({ reason: z.string().max(2000) }), req.body).reason)
));

router.post("/pause", Permission.auth(), flag, handle(async (req: AuthRequest) =>
  billing.pauseSubscription(req.auth!.sub, parse(z.object({ months: z.number().int() }), req.body).months, clientIp(req))
));

router.post("/resume", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  await billing.resumeSubscription(req.auth!.sub, clientIp(req));
  return { ok: true };
}));

router.post("/cancel", Permission.auth(), flag, handle(async (req: AuthRequest) => billing.cancelSubscription(req.auth!.sub, clientIp(req))));

router.post("/journey/complete", Permission.role(["SEEKER"]), flag, handle(async (req: AuthRequest) => {
  await billing.completeJourney(req.auth!.sub);
  return { ok: true, becomeMentorUrl: "/mentors/earn" };
}));

// ── Live sessions (Guide) ─────────────────────────────────────────────────────

const windowSchema = z.object({
  weekday: z.number().int().min(0).max(6),
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(1).max(1440),
  timezone: z.string().min(1).max(64),
});

router.get("/live/sessions", Permission.auth(), flag, handle(async (req: AuthRequest) => ({ sessions: await live.listMySessions(req.auth!.sub) })));

router.get("/live/availability/:mentorId", Permission.auth(), flag, handle(async (req: AuthRequest) =>
  ({ windows: await live.getAvailability(req.auth!.sub, String(req.params.mentorId)) })
));

router.put("/live/availability", Permission.role(["MENTOR"]), flag, handle(async (req: AuthRequest) => {
  await live.setAvailability(req.auth!.sub, parse(z.object({ windows: z.array(windowSchema).max(50) }), req.body).windows);
  return { ok: true };
}));

router.post("/live/sessions", Permission.role(["SEEKER"]), flag, handle(async (req: AuthRequest) => {
  const body = parse(z.object({ mentorId: z.string().min(1), startsAt: z.string().datetime(), mode: z.enum(["VIDEO", "VOICE"]) }), req.body);
  return live.bookSession({ menteeId: req.auth!.sub, mentorId: body.mentorId, startsAt: new Date(body.startsAt), mode: body.mode });
}));

router.get("/live/slots/:mentorId", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  const days = parse(z.object({ days: z.coerce.number().int().min(1).max(30).default(14) }), req.query).days;
  return { slots: await live.openSlots(req.auth!.sub, String(req.params.mentorId), days) };
}));

/** Personal, short-lived video join link (only the two participants, only inside the join window). */
router.post("/live/sessions/:id/join", Permission.auth(), flag, handle(async (req: AuthRequest) => live.joinSession(String(req.params.id), req.auth!.sub)));

router.post("/live/sessions/:id/cancel", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  await live.cancelSession(String(req.params.id), req.auth!.sub);
  return { ok: true };
}));

router.post("/live/sessions/:id/confirm", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  const body = parse(z.object({ actualMinutes: z.number().int().optional() }), req.body ?? {});
  await live.confirmSession(String(req.params.id), req.auth!.sub, body.actualMinutes);
  return { ok: true };
}));

router.post("/live/sessions/:id/no-show", Permission.auth(), flag, handle(async (req: AuthRequest) => {
  await live.reportNoShow(String(req.params.id), req.auth!.sub);
  return { ok: true };
}));

router.post("/live/sessions/:id/dispute", Permission.role(["SEEKER"]), flag, handle(async (req: AuthRequest) => {
  await live.disputeSession(String(req.params.id), req.auth!.sub, parse(z.object({ reason: z.string().min(5).max(1000) }), req.body).reason);
  return { ok: true };
}));

export default router;
