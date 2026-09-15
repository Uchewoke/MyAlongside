import dns from "dns";
import path from "path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

// Some networks advertise IPv6 without actually routing it, which makes
// Node's default (IPv6-first) DNS resolution hang for tens of seconds before
// falling back to IPv4 — surfacing as a Prisma P1001 "can't reach database
// server". Preferring IPv4 avoids that stall.
dns.setDefaultResultOrder("ipv4first");

// Ensure Prisma always sees DATABASE_URL in monorepo runs.
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../../../.env"), override: false });

declare global {
  // eslint-disable-next-line no-var
  var __prisma: PrismaClient | undefined;
}

const basePrisma =
  global.__prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["query", "warn", "error"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  global.__prisma = basePrisma;
}

// Our DB (Neon) auto-suspends its compute after a period of inactivity,
// closing every pooled connection when it does. Prisma's own pool doesn't
// find out until it tries to reuse one of those sockets, which surfaces as
// `Error { kind: Closed, cause: None }` — normally on the first query after
// an idle gap. That's usually invisible (Prisma opens a fresh connection on
// the next call), but if it lands on the call actually in flight, it throws
// straight to the caller (e.g. a login request landing right on a wake-up).
// One retry against a fresh connection fixes that. This only wraps
// individual operations — not $transaction as a whole — so an interactive
// transaction's connection is never silently swapped mid-flight; a dead
// transaction still fails and surfaces normally, which is the safe behavior.
function isStaleConnectionError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /kind:\s*Closed/i.test(message) || /connection\s+is\s+closed/i.test(message);
}

export const prisma = basePrisma.$extends({
  query: {
    async $allOperations({ args, query }) {
      try {
        return await query(args);
      } catch (err) {
        if (!isStaleConnectionError(err)) throw err;
        await new Promise((resolve) => setTimeout(resolve, 150));
        return query(args);
      }
    },
  },
});

// `prisma` is a $extends(...)-wrapped client, so the `tx` passed to
// prisma.$transaction(async (tx) => ...) is typed as an extended client, not
// the generated Prisma.TransactionClient (which assumes an unextended
// client). Derive the transaction-client type from `prisma` itself so
// functions that accept `tx` type-check against what callers actually pass.
export type TransactionClient = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$use" | "$transaction" | "$extends"
>;
