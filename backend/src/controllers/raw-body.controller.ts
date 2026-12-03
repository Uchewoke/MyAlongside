/**
 * Handlers that need the raw request body. They are registered in index.ts
 * BEFORE the global 64kb JSON parser (same pattern as the Stripe webhook).
 */

import type { Request, Response } from "express";
import type { AuthRequest } from "../middleware/auth.middleware";
import { isFeatureEnabled } from "../lib/platform-settings";
import { getDocumentStorage, verifyFileToken } from "../lib/document-storage";
import { getBackgroundCheckProvider } from "../services/credentialing/providers";
import { applyBackgroundResult, uploadCredentialDocument } from "../services/credentialing/credentialing.service";

/** PUT /api/credentialing/credentials/:id/document — raw file body. Mounted after requireAuth + requireRole("MENTOR"). */
export async function uploadCredentialDocumentRaw(req: AuthRequest, res: Response): Promise<void> {
  try {
    if (!(await isFeatureEnabled("credentialing_v2"))) {
      res.status(404).json({ error: "Route not found." });
      return;
    }
    const contentType = String(req.headers["content-type"] ?? "").split(";")[0].trim();
    await uploadCredentialDocument(req.auth!.sub, String(req.params.id), req.body as Buffer, contentType);
    res.json({ ok: true });
  } catch (err) {
    const e = err as { status?: number; message: string };
    if (e.status && e.status < 500) {
      res.status(e.status).json({ error: e.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Upload failed." });
  }
}

/** GET /api/files/:token — serves a private document for a valid, unexpired signed token. */
export async function serveSignedFile(req: Request, res: Response): Promise<void> {
  // Everything inside try: a missing FILE_URL_SIGNING_KEY or a storage outage
  // must become an error response, never an unhandled rejection (which would
  // exit the whole API process under Express 4).
  try {
    const key = verifyFileToken(String(req.params.token));
    if (!key) {
      res.status(403).json({ error: "This link has expired." });
      return;
    }
    const file = await getDocumentStorage().get(key);
    if (!file) {
      res.status(404).json({ error: "Not found." });
      return;
    }
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", "attachment");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(file.body);
  } catch (err) {
    console.error("[files] failed to serve document:", (err as Error).message);
    if (!res.headersSent) res.status(503).json({ error: "Documents are unavailable right now." });
  }
}

/** POST /api/credentialing/webhooks/background — vendor-signed. */
export async function backgroundCheckWebhook(req: Request, res: Response): Promise<void> {
  // Provider lookup is inside try: an unconfigured provider in production
  // throws, and that must not crash the process (this route is public).
  try {
    const evt = getBackgroundCheckProvider().parseWebhook(req.body as Buffer, req.headers);
    if (!evt) {
      res.status(400).json({ error: "Invalid signature or event." });
      return;
    }
    const outcome = await applyBackgroundResult(evt);
    res.json({ received: true, outcome });
  } catch (err) {
    console.error("[background] webhook failed:", (err as Error).message);
    if (!res.headersSent) res.status(503).json({ error: "Failed to process webhook." });
  }
}
