import { Request, Response } from "express";
import Stripe from "stripe";
import { getStripe } from "../lib/stripe";
import { processStripeEvent } from "../services/billing/stripe-webhooks";

/**
 * Verify a Stripe signature against the raw body. Returns the event, or null
 * after answering 400. The raw body is required — see the route registration
 * in index.ts (no JSON parser runs before these routes).
 */
function verify(req: Request, res: Response, secret: string | undefined): Stripe.Event | null {
  const signature = req.headers["stripe-signature"];
  if (typeof signature !== "string") {
    res.status(400).send("Missing Stripe signature header.");
    return null;
  }
  if (!secret) {
    res.status(500).send("Webhook secret not configured.");
    return null;
  }
  try {
    return getStripe().webhooks.constructEvent(req.body, signature, secret);
  } catch (err) {
    res.status(400).send(`Webhook Error: ${(err as Error).message}`);
    return null;
  }
}

async function dispatchEvent(event: Stripe.Event, provider: string, res: Response): Promise<void> {
  try {
    const outcome = await processStripeEvent(event, provider);
    res.json({ received: true, outcome });
  } catch (err) {
    console.error(`[stripe] Failed to process ${event.type} ${event.id}:`, err);
    // 500 → Stripe retries; the idempotency table makes retries safe.
    res.status(500).json({ error: "Failed to process Stripe webhook." });
  }
}

/** Platform account events (billing, identity). */
export async function handleStripeWebhook(req: Request, res: Response): Promise<void> {
  const event = verify(req, res, process.env.STRIPE_WEBHOOK_SECRET);
  if (event) await dispatchEvent(event, "stripe", res);
}

/** Connected-account events (Express mentor accounts: account.updated, ...). */
export async function handleStripeConnectWebhook(req: Request, res: Response): Promise<void> {
  const event = verify(req, res, process.env.STRIPE_CONNECT_WEBHOOK_SECRET);
  if (event) await dispatchEvent(event, "stripe_connect", res);
}
