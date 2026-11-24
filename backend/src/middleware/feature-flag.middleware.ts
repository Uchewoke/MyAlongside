import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { FeatureFlag } from "../config/monetization";
import { isFeatureEnabled } from "../lib/platform-settings";

/** 404s the route while the flag is off, so disabled features are invisible. */
export function requireFlag(flag: FeatureFlag): RequestHandler {
  return async (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (await isFeatureEnabled(flag)) return next();
      res.status(404).json({ error: "Route not found." });
    } catch (err) {
      next(err);
    }
  };
}
