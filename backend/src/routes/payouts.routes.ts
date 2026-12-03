/** /api/payouts — mentor-facing earnings + Stripe Connect (mentor_payouts). */

import { z } from "zod";
import { createSecureRouter, Permission } from "../middleware/permissions.middleware";
import { requireFlag } from "../middleware/feature-flag.middleware";
import type { AuthRequest } from "../middleware/auth.middleware";
import { handle, parse } from "../lib/http";
import * as payouts from "../services/payouts/payouts.service";

const router = createSecureRouter();
const flag = requireFlag("mentor_payouts");
const mentor = ["MENTOR"];

router.get("/me", Permission.role(mentor), flag, handle(async (req: AuthRequest) => payouts.mentorEarningsDashboard(req.auth!.sub)));
router.post("/onboarding", Permission.role(mentor), flag, handle(async (req: AuthRequest) => payouts.startOnboarding(req.auth!.sub)));
router.post("/dashboard-link", Permission.role(mentor), flag, handle(async (req: AuthRequest) => payouts.dashboardLoginLink(req.auth!.sub)));
router.post("/refresh", Permission.role(mentor), flag, handle(async (req: AuthRequest) => ({ account: await payouts.refreshAccount(req.auth!.sub) })));
router.put("/donation", Permission.role(mentor), flag, handle(async (req: AuthRequest) => {
  const body = parse(z.object({ donateToPool: z.boolean(), donatePercent: z.number().int().min(1).max(100) }), req.body);
  await payouts.setDonation(req.auth!.sub, body.donateToPool, body.donatePercent);
  return { ok: true };
}));

export default router;
