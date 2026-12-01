import { describe, expect, it, vi } from "vitest";
import { assertPricesBelongToThisStripe } from "../../backend/src/services/billing/stripe-mapping-check";

const stripeWith = (known: string[]) => {
  const retrieve = vi.fn(async (id: string) => {
    if (!known.includes(id)) throw Object.assign(new Error("No such price"), { code: "resource_missing" });
    return { id };
  });
  return { stripe: { prices: { retrieve } } as any, retrieve };
};

describe("stripe-sync refuses a database synced with another Stripe key", () => {
  it("names the prices that belong to another account or mode", async () => {
    const { stripe } = stripeWith(["price_live"]);
    const check = assertPricesBelongToThisStripe(stripe, [
      { lookupKey: "companion_monthly_599", stripePriceId: "price_test" },
      { lookupKey: "guide_monthly_1999", stripePriceId: "price_live" },
    ]);
    await expect(check).rejects.toThrow(/different Stripe account or mode.*: companion_monthly_599\. /);
  });

  it("allows a first sync, unmapped prices, and re-running with the same key", async () => {
    const { stripe, retrieve } = stripeWith(["price_a"]);
    await assertPricesBelongToThisStripe(stripe, []);
    await assertPricesBelongToThisStripe(stripe, [
      { lookupKey: "a", stripePriceId: "price_a" },
      { lookupKey: "b", stripePriceId: null },
    ]);
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it("doesn't mistake an outage or bad key for a mismatch", async () => {
    const stripe = { prices: { retrieve: async () => { throw new Error("connection failed"); } } } as any;
    await expect(assertPricesBelongToThisStripe(stripe, [{ lookupKey: "a", stripePriceId: "price_a" }])).rejects.toThrow("connection failed");
  });
});
