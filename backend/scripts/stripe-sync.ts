/**
 * Idempotently sync the plan/price catalog from config/monetization.ts into
 * Stripe and the database.
 *
 *   npx ts-node scripts/stripe-sync.ts            # Stripe + DB
 *   npx ts-node scripts/stripe-sync.ts --db-only  # DB only (dev without Stripe)
 *
 * - Products get deterministic ids (myalongside_<plan>), so re-runs find them.
 * - Prices are found by lookup_key; missing ones are created. Existing Stripe
 *   Prices are NEVER edited. If a config amount changes, give it a new
 *   lookupKey (or use the admin price editor, which does exactly that).
 * - Test and live mode need separate databases. If the database already maps
 *   prices this Stripe key can't see, the sync stops before changing anything.
 * - The pre-existing $5.99 "Live Event Access" price (STRIPE_PRICE_LIVE_EVENT)
 *   is mapped to the Companion plan as a legacy PriceOption — existing
 *   subscribers keep their exact billing.
 */

import path from "path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env"), override: false });

import { DEFAULT_MONETIZATION_CONFIG, type PlanCode } from "../src/config/monetization";
import { getStripe } from "../src/lib/stripe";
import { assertPricesBelongToThisStripe } from "../src/services/billing/stripe-mapping-check";
import { withRls, SYSTEM } from "../src/lib/rls";
import { prisma } from "../src/lib/prisma";
import { writeAuditLogTx } from "../src/lib/audit";

const dbOnly = process.argv.includes("--db-only");
const config = DEFAULT_MONETIZATION_CONFIG;
const PLAN_ORDER: PlanCode[] = ["FIRST_STEPS", "COMPANION", "GUIDE", "JOURNEY_PASS"];

async function ensureProduct(id: string, name: string, description: string): Promise<string | null> {
  if (dbOnly) return null;
  const stripe = getStripe();
  try {
    const p = await stripe.products.retrieve(id);
    return p.id;
  } catch (err: any) {
    if (err?.code !== "resource_missing") throw err;
    const p = await stripe.products.create({ id, name, description });
    console.log(`  created product ${p.id}`);
    return p.id;
  }
}

async function ensurePrice(productId: string | null, p: (typeof config.pricing.prices)[number]): Promise<string | null> {
  if (dbOnly || !productId) return null;
  const stripe = getStripe();
  const found = await stripe.prices.list({ lookup_keys: [p.lookupKey], limit: 1 });
  if (found.data[0]) {
    const existing = found.data[0];
    if (existing.unit_amount !== p.amountCents) {
      console.warn(`  ! ${p.lookupKey}: Stripe has ${existing.unit_amount}¢, config has ${p.amountCents}¢. Not editing — use a new lookupKey.`);
    }
    return existing.id;
  }
  const created = await stripe.prices.create({
    product: productId,
    currency: config.pricing.currency,
    unit_amount: p.amountCents,
    lookup_key: p.lookupKey,
    nickname: p.label,
    ...(p.interval === "ONE_TIME" ? {} : { recurring: { interval: p.interval === "YEAR" ? "year" : "month" } }),
    metadata: { plan: p.plan, kind: p.kind },
  });
  console.log(`  created price ${p.lookupKey} → ${created.id}`);
  return created.id;
}

async function main() {
  console.log(dbOnly ? "Syncing catalog (DB only)..." : "Syncing catalog to Stripe + DB...");

  // Must run before any write to Stripe or the database.
  if (!dbOnly) {
    const mapped = await withRls(SYSTEM, (tx) => tx.priceOption.findMany({ select: { lookupKey: true, stripePriceId: true } }));
    await assertPricesBelongToThisStripe(getStripe(), mapped);
  }

  const productIds: Record<string, string | null> = {};
  for (const [i, code] of PLAN_ORDER.entries()) {
    const plan = config.pricing.plans[code];
    if (code !== "FIRST_STEPS") {
      productIds[code] = await ensureProduct(`myalongside_${code.toLowerCase()}`, `MyAlongside ${plan.name}`, plan.description);
    }
    await withRls(SYSTEM, (tx) =>
      tx.plan.upsert({
        where: { code },
        create: { code, name: plan.name, description: plan.description, entitlements: plan.entitlements as any, sortOrder: i, stripeProductId: productIds[code] ?? null },
        // Entitlements are kept in sync with config; names/descriptions are admin-editable, so leave them.
        update: { entitlements: plan.entitlements as any, ...(productIds[code] ? { stripeProductId: productIds[code] } : {}) },
      })
    );
  }
  productIds.GIFT = await ensureProduct("myalongside_companion_gift", "MyAlongside Companion Gift", "Gift months of Companion to someone else.");

  for (const p of config.pricing.prices) {
    const productId = p.kind === "GIFT" ? productIds.GIFT : productIds[p.plan];
    const stripePriceId = await ensurePrice(productId, p);
    await withRls(SYSTEM, async (tx) => {
      const plan = await tx.plan.findUniqueOrThrow({ where: { code: p.plan } });
      const existing = await tx.priceOption.findUnique({ where: { lookupKey: p.lookupKey } });
      if (existing) {
        if (stripePriceId && !existing.stripePriceId) await tx.priceOption.update({ where: { id: existing.id }, data: { stripePriceId } });
        return;
      }
      const created = await tx.priceOption.create({
        data: {
          planId: plan.id,
          lookupKey: p.lookupKey,
          kind: p.kind,
          amountCents: p.amountCents,
          interval: p.interval,
          label: p.label,
          months: p.months ?? null,
          durationDays: p.durationDays ?? null,
          pickable: p.pickable ?? false,
          isDefault: p.isDefault ?? false,
          stripePriceId,
        },
      });
      await writeAuditLogTx(tx, { action: "SETTINGS_PRICE_SEEDED", resource: "PriceOption", resourceId: created.id, afterState: { lookupKey: p.lookupKey, amountCents: p.amountCents } });
    });
  }

  const legacyPrice = process.env.STRIPE_PRICE_LIVE_EVENT;
  if (legacyPrice) {
    await withRls(SYSTEM, async (tx) => {
      const plan = await tx.plan.findUniqueOrThrow({ where: { code: "COMPANION" } });
      await tx.priceOption.upsert({
        where: { lookupKey: config.pricing.legacyPriceLookupKey },
        create: {
          planId: plan.id,
          lookupKey: config.pricing.legacyPriceLookupKey,
          kind: "SUBSCRIPTION",
          amountCents: config.pricing.companionBaseCents,
          interval: "MONTH",
          label: "$5.99 / month (original)",
          isLegacy: true,
          stripePriceId: legacyPrice,
        },
        update: { stripePriceId: legacyPrice },
      });
    });
    console.log(`  legacy price ${legacyPrice} → Companion (no billing change)`);
  } else {
    console.warn("  STRIPE_PRICE_LIVE_EVENT not set — legacy subscribers can't be mapped until it is.");
  }

  console.log("Done.");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
