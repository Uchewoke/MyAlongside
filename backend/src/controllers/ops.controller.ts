import { Response } from "express";
import { z } from "zod";
import { runAgentDetailed } from "../lib/anthropic";
import { writeAuditLog, reqMeta } from "../lib/audit";
import { opsBriefingPrompt, opsSystemPrompt } from "../lib/ops-manager";
import { AuthRequest } from "../middleware/auth.middleware";
import { buildBriefingSections, parseRecommendations, ruleBasedRecommendations } from "../services/ops-briefing.service";
import { buildOpsSnapshot } from "../services/ops-snapshot.service";

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(4000),
      })
    )
    .min(1)
    .max(30),
});

/** GET /api/ops/snapshot — counts-only platform health. [admin, read-only] */
export async function getOpsSnapshot(req: AuthRequest, res: Response): Promise<void> {
  try {
    const snapshot = await buildOpsSnapshot();
    await writeAuditLog({ userId: req.auth?.sub, action: "OPS_SNAPSHOT_VIEWED", resource: "OpsSnapshot", ...reqMeta(req) });
    res.json({ snapshot });
  } catch (err) {
    console.error("Error building ops snapshot:", err);
    res.status(500).json({ error: "Could not load the operations snapshot." });
  }
}

/** POST /api/ops/chat — one turn with the Operations Manager, grounded in a fresh snapshot. [admin, read-only] */
export async function chatWithOps(req: AuthRequest, res: Response): Promise<void> {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten().fieldErrors });
    return;
  }
  try {
    const snapshot = await buildOpsSnapshot();
    const result = await runAgentDetailed({
      system: opsSystemPrompt(snapshot),
      messages: parsed.data.messages,
      maxTokens: 1200,
    });
    // Audit who used it and what it cost — never the question or answer text.
    await writeAuditLog({
      userId: req.auth?.sub,
      action: "OPS_CHAT",
      resource: "OpsManager",
      metadata: {
        model: result.model,
        stopReason: result.stopReason,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        turns: parsed.data.messages.length,
      },
      ...reqMeta(req),
    });
    res.json({
      text: result.text,
      snapshotAt: snapshot.generatedAt,
      truncated: result.stopReason === "max_tokens",
    });
  } catch (err) {
    console.error("Error in ops chat:", err);
    res.status(500).json({ error: "The Operations Manager is unavailable right now." });
  }
}

/**
 * POST /api/ops/briefing — structured briefing. [admin, read-only]
 * Sections are built from the snapshot; Claude only picks the three recommendations,
 * and a rule-based list is used if its reply is missing or malformed.
 */
export async function getOpsBriefing(req: AuthRequest, res: Response): Promise<void> {
  try {
    const snapshot = await buildOpsSnapshot();
    let recommendations = null as ReturnType<typeof parseRecommendations>;
    let source: "claude" | "rules" = "rules";
    let usage: Record<string, unknown> = {};

    try {
      const result = await runAgentDetailed({
        system: opsBriefingPrompt(snapshot),
        messages: [{ role: "user", content: "Give me the three recommended actions." }],
        maxTokens: 600,
      });
      recommendations = parseRecommendations(result.text);
      usage = { model: result.model, stopReason: result.stopReason, inputTokens: result.inputTokens, outputTokens: result.outputTokens };
      if (recommendations) source = "claude";
    } catch (err) {
      console.error("Ops briefing: Claude unavailable, using rule-based recommendations:", err);
    }

    await writeAuditLog({
      userId: req.auth?.sub,
      action: "OPS_BRIEFING",
      resource: "OpsManager",
      metadata: { recommendationsSource: source, ...usage },
      ...reqMeta(req),
    });
    res.json({
      generatedAt: snapshot.generatedAt,
      sections: buildBriefingSections(snapshot),
      recommendations: recommendations ?? ruleBasedRecommendations(snapshot),
      recommendationsSource: source,
    });
  } catch (err) {
    console.error("Error building ops briefing:", err);
    res.status(500).json({ error: "Could not build the briefing." });
  }
}
