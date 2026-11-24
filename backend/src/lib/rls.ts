/**
 * Row Level Security context for the pricing/payouts/credentialing tables.
 *
 * Every table added by migration 20261124000000_monetization_v2 has RLS
 * ENABLED and FORCED. Policies read two transaction-local settings:
 *   app.role    — ADMIN | SYSTEM | MENTOR | SEEKER
 *   app.user_id — the acting user's id ('' for SYSTEM)
 *
 * Outside withRls() those settings are empty, so the policies match nothing:
 * a stray `prisma.earningEvent.findMany()` returns [] instead of leaking rows.
 *
 * Use:
 *   - userCtx(req.auth)  → reads scoped to the caller's own rows (defense in depth
 *                          on top of the controller's own checks).
 *   - SYSTEM             → server-side writes after the controller authorized the action,
 *                          webhooks, and background jobs.
 *   - adminCtx(userId)   → admin console reads/writes.
 */

import { prisma, type TransactionClient } from "./prisma";

export type RlsRole = "ADMIN" | "SYSTEM" | "MENTOR" | "SEEKER";

export interface RlsContext {
  role: RlsRole;
  userId?: string | null;
}

export const SYSTEM: RlsContext = { role: "SYSTEM", userId: null };

export function adminCtx(userId: string): RlsContext {
  return { role: "ADMIN", userId };
}

/** Context for an authenticated end user. ADMIN tokens map to ADMIN. */
export function userCtx(auth: { sub: string; role: string } | undefined): RlsContext {
  if (!auth) throw new Error("userCtx requires an authenticated request.");
  const role: RlsRole = auth.role === "ADMIN" ? "ADMIN" : auth.role === "MENTOR" ? "MENTOR" : "SEEKER";
  return { role, userId: auth.sub };
}

export type Tx = TransactionClient;

/**
 * Run `fn` inside a transaction with the RLS context applied. Nested calls
 * should pass the `tx` through rather than calling withRls again.
 */
export async function withRls<T>(
  ctx: RlsContext,
  fn: (tx: Tx) => Promise<T>,
  options: { timeoutMs?: number } = {}
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.role', ${ctx.role}, true), set_config('app.user_id', ${ctx.userId ?? ""}, true)`;
      return fn(tx as unknown as Tx);
    },
    { timeout: options.timeoutMs ?? 15_000, maxWait: 10_000 }
  );
}
