import type { Request, Response, NextFunction, RequestHandler } from "express";
import type { ZodTypeAny, z } from "zod";

/** Errors thrown by services that carry an HTTP status (BillingError, CredentialError, PayoutError...). */
export interface StatusError extends Error {
  status?: number;
}

/**
 * Wrap an async handler: service errors with a `status` map to that status
 * with their message; anything else is a 500 with no details leaked.
 */
export function handle(fn: (req: any, res: Response) => Promise<unknown>): RequestHandler {
  return async (req: Request, res: Response, _next: NextFunction) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent) res.json(result ?? { ok: true });
    } catch (err) {
      const e = err as StatusError;
      if (typeof e.status === "number" && e.status >= 400 && e.status < 500) {
        res.status(e.status).json({ error: e.message });
        return;
      }
      console.error(err);
      if (!res.headersSent) res.status(e.status && e.status >= 500 ? e.status : 500).json({ error: "Something went wrong. Please try again." });
    }
  };
}

export class ValidationError extends Error {
  status = 400;
}

/** Zod parse that throws a 400 ValidationError with flattened details. */
export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const flat = result.error.flatten();
    const first = Object.entries(flat.fieldErrors)[0];
    throw new ValidationError(first ? `${first[0]}: ${(first[1] as string[])[0]}` : flat.formErrors[0] ?? "Invalid request.");
  }
  return result.data;
}

/**
 * The client address as verified by our proxy. index.ts sets `trust proxy 1`,
 * so Express derives req.ip from the hop Nginx appended. Never read the
 * leftmost X-Forwarded-For entry: the client controls it.
 */
export function clientIp(req: Request): string | undefined {
  return req.ip ?? req.socket?.remoteAddress;
}
