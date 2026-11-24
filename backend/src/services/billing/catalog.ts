/**
 * Plan & price catalog. DB rows (Plan / PriceOption) are seeded from
 * config/monetization.ts by scripts/stripe-sync.ts and edited in the admin
 * console. The client only ever sends a lookupKey; amounts and Stripe IDs
 * are always resolved here, server-side.
 */

import type { Tx } from "../../lib/rls";

export interface PublicPrice {
  lookupKey: string;
  plan: string;
  kind: string;
  amountCents: number;
  interval: string;
  label: string;
  months: number | null;
  durationDays: number | null;
  pickable: boolean;
  isDefault: boolean;
}

export interface PublicPlan {
  code: string;
  name: string;
  description: string;
  entitlements: unknown;
  prices: PublicPrice[];
}

export async function listPublicCatalog(tx: Tx): Promise<PublicPlan[]> {
  const plans = await tx.plan.findMany({
    where: { active: true },
    orderBy: { sortOrder: "asc" },
    include: { prices: { where: { active: true, isLegacy: false }, orderBy: { amountCents: "asc" } } },
  });
  return plans.map((p: any) => ({
    code: p.code,
    name: p.name,
    description: p.description,
    entitlements: p.entitlements,
    prices: p.prices.map((o: any) => ({
      lookupKey: o.lookupKey,
      plan: p.code,
      kind: o.kind,
      amountCents: o.amountCents,
      interval: o.interval,
      label: o.label,
      months: o.months,
      durationDays: o.durationDays,
      pickable: o.pickable,
      isDefault: o.isDefault,
    })),
  }));
}

export async function findActivePrice(tx: Tx, lookupKey: string) {
  return tx.priceOption.findFirst({
    where: { lookupKey, active: true, isLegacy: false, plan: { active: true } },
    include: { plan: true },
  });
}

/** Any price, including inactive/legacy ones — used to map Stripe events. */
export async function findPriceByStripeId(tx: Tx, stripePriceId: string) {
  return tx.priceOption.findUnique({ where: { stripePriceId }, include: { plan: true } });
}
