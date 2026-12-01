import type Stripe from "stripe";

/**
 * Stripe prices exist in exactly one account and mode (test or live). Throws
 * if the database already maps prices the current key can't see, which means
 * it was synced with a different key. Any other Stripe error is rethrown.
 */
export async function assertPricesBelongToThisStripe(
  stripe: Pick<Stripe, "prices">,
  mappings: { lookupKey: string; stripePriceId: string | null }[]
): Promise<void> {
  const foreign: string[] = [];
  for (const m of mappings) {
    if (!m.stripePriceId) continue;
    try {
      await stripe.prices.retrieve(m.stripePriceId);
    } catch (err) {
      if ((err as { code?: string }).code !== "resource_missing") throw err;
      foreign.push(m.lookupKey);
    }
  }
  if (foreign.length) {
    throw new Error(
      `This database is linked to prices from a different Stripe account or mode (test/live): ${foreign.join(", ")}. ` +
        "Nothing was changed. Use separate databases for test and live, and check STRIPE_SECRET_KEY and DATABASE_URL."
    );
  }
}
