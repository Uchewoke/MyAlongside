/**
 * Map existing $5.99 subscribers (STRIPE_PRICE_LIVE_EVENT) onto the Companion
 * plan in the database. Read-only against Stripe — billing is not touched.
 * Safe to re-run (upserts by Stripe subscription id).
 *
 *   npx ts-node scripts/backfill-legacy-subscribers.ts --dry-run
 *   npx ts-node scripts/backfill-legacy-subscribers.ts
 *
 * Run scripts/stripe-sync.ts first so the legacy PriceOption exists.
 */

import path from "path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env"), override: false });

import { getStripe } from "../src/lib/stripe";
import { withRls, SYSTEM } from "../src/lib/rls";
import { prisma } from "../src/lib/prisma";
import { upsertSubscriptionFromStripe } from "../src/services/billing/stripe-webhooks";

const dryRun = process.argv.includes("--dry-run");

async function main() {
  const priceId = process.env.STRIPE_PRICE_LIVE_EVENT;
  if (!priceId) throw new Error("STRIPE_PRICE_LIVE_EVENT must be set.");
  const legacy = await withRls(SYSTEM, (tx) => tx.priceOption.findUnique({ where: { stripePriceId: priceId } }));
  if (!legacy) throw new Error("Legacy PriceOption missing — run scripts/stripe-sync.ts first.");

  let seen = 0;
  let mapped = 0;
  let skipped = 0;
  for await (const sub of getStripe().subscriptions.list({ price: priceId, status: "all", limit: 100 })) {
    seen++;
    if (["canceled", "incomplete_expired"].includes(sub.status)) {
      skipped++;
      continue;
    }
    if (dryRun) {
      console.log(`would map ${sub.id} (${sub.status}) customer=${typeof sub.customer === "string" ? sub.customer : sub.customer.id}`);
      mapped++;
      continue;
    }
    const saved = await withRls(SYSTEM, (tx) => upsertSubscriptionFromStripe(tx, sub));
    if (saved) mapped++;
    else skipped++;
  }
  console.log(`${dryRun ? "[dry run] " : ""}seen=${seen} mapped=${mapped} skipped=${skipped}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
