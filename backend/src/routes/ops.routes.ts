import rateLimit from "express-rate-limit";
import { createSecureRouter, Permission } from "../middleware/permissions.middleware";
import { chatWithOps, getOpsBriefing, getOpsSnapshot } from "../controllers/ops.controller";

const router = createSecureRouter();

// Every chat turn or briefing is a paid Claude call plus a handful of DB aggregates.
const opsChatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many requests. Please wait a minute." },
});

// Admin-only, read-only: no route here writes to the database.
router.get("/snapshot", Permission.admin(), getOpsSnapshot);
router.post("/chat", Permission.admin(opsChatLimiter), chatWithOps);
router.post("/briefing", Permission.admin(opsChatLimiter), getOpsBriefing);

export default router;
