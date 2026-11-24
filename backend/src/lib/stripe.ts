import Stripe from "stripe";

/**
 * Shared, lazily-created Stripe client. Lazy so modules can be imported (and
 * unit-tested) without STRIPE_SECRET_KEY; the first real call fails loudly if
 * the key is missing. Tests replace it with setStripeClientForTests().
 */
let client: Stripe | null = null;

export function getStripe(): Stripe {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("STRIPE_SECRET_KEY must be set.");
  client = new Stripe(key, { apiVersion: "2024-06-20" });
  return client;
}

export function setStripeClientForTests(fake: unknown): void {
  client = fake as Stripe;
}

export const FRONTEND_URL = process.env.FRONTEND_URL ?? process.env.WEB_URL ?? "http://localhost:3000";
