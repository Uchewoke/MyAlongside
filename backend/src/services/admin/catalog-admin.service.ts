/**
 * Admin: plans & prices, flags/config, sponsors & codes, gifts, pool.
 *
 * Price editing NEVER modifies an existing Stripe Price: a new amount is a new
 * Price (new lookup key) and the old PriceOption is deactivated locally, so
 * current subscribers keep exactly what they signed up for.
 */

import crypto from "crypto";
import { getStripe } from "../../lib/stripe";
import { withRls, adminCtx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig, setPlatformSetting, getAllFlags } from "../../lib/platform-settings";
import { sha256Hex, generateCode, normalizeCode } from "../../lib/secure-crypto";
import { FEATURE_FLAGS, type FeatureFlag } from "../../config/monetization";
import { poolBalanceCents } from "../billing/billing.service";

export class AdminError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// ── Flags & config ────────────────────────────────────────────────────────────

export async function getSettings(adminId: string) {
  const [flags, config, overrides] = await Promise.all([
    getAllFlags(),
    getMonetizationConfig(),
    withRls(adminCtx(adminId), (tx) => tx.platformSetting.findUnique({ where: { key: "monetization" } })),
  ]);
  return { flags, config, overrides: overrides?.value ?? {} };
}

export async function setFlag(adminId: string, flag: FeatureFlag, enabled: boolean) {
  if (!FEATURE_FLAGS.includes(flag)) throw new AdminError("Unknown flag.", 404);
  await withRls(adminCtx(adminId), async (tx) => {
    const before = await tx.platformSetting.findUnique({ where: { key: `flag:${flag}` } });
    await setPlatformSetting(tx, `flag:${flag}`, enabled, adminId);
    await writeAuditLogTx(tx, { userId: adminId, action: "SETTINGS_FLAG_CHANGED", resource: "PlatformSetting", resourceId: `flag:${flag}`, beforeState: { value: before?.value ?? null }, afterState: { value: enabled } });
  });
}

/** Sections an admin may override. Plans/prices are edited through the price editor. */
const EDITABLE_SECTIONS = new Set(["payouts", "credentialing", "pricing"]);
const NON_EDITABLE_PRICING_KEYS = new Set(["plans", "prices", "legacyPriceLookupKey", "currency"]);

export async function setConfigOverride(adminId: string, override: Record<string, unknown>) {
  for (const [section, value] of Object.entries(override)) {
    if (!EDITABLE_SECTIONS.has(section) || typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new AdminError(`"${section}" can't be overridden here.`);
    }
    if (section === "pricing") {
      for (const k of Object.keys(value)) if (NON_EDITABLE_PRICING_KEYS.has(k)) throw new AdminError(`pricing.${k} is managed by the price editor.`);
    }
  }
  await withRls(adminCtx(adminId), async (tx) => {
    const before = await tx.platformSetting.findUnique({ where: { key: "monetization" } });
    await setPlatformSetting(tx, "monetization", override, adminId);
    await writeAuditLogTx(tx, { userId: adminId, action: "SETTINGS_CONFIG_CHANGED", resource: "PlatformSetting", resourceId: "monetization", beforeState: { value: before?.value ?? null }, afterState: { value: override } });
  });
}

// ── Plans & prices ────────────────────────────────────────────────────────────

export async function getCatalog(adminId: string) {
  return withRls(adminCtx(adminId), (tx) =>
    tx.plan.findMany({ orderBy: { sortOrder: "asc" }, include: { prices: { orderBy: [{ active: "desc" }, { amountCents: "asc" }] } } })
  );
}

export async function updatePlan(adminId: string, code: string, data: { name?: string; description?: string; active?: boolean }) {
  await withRls(adminCtx(adminId), async (tx) => {
    const plan = await tx.plan.findUnique({ where: { code: code as any } });
    if (!plan) throw new AdminError("Plan not found.", 404);
    const updated = await tx.plan.update({ where: { id: plan.id }, data });
    await writeAuditLogTx(tx, { userId: adminId, action: "SETTINGS_PLAN_UPDATED", resource: "Plan", resourceId: plan.id, beforeState: { name: plan.name, description: plan.description, active: plan.active }, afterState: { name: updated.name, description: updated.description, active: updated.active } });
  });
}

export interface NewPriceInput {
  plan: "COMPANION" | "GUIDE" | "JOURNEY_PASS";
  kind: "SUBSCRIPTION" | "GIFT" | "PASS";
  amountCents: number;
  interval: "MONTH" | "YEAR" | "ONE_TIME";
  label: string;
  months?: number;
  durationDays?: number;
  pickable?: boolean;
  isDefault?: boolean;
  replacesLookupKey?: string;
}

export async function createPrice(adminId: string, input: NewPriceInput) {
  if (!Number.isInteger(input.amountCents) || input.amountCents < 100 || input.amountCents > 100_000) throw new AdminError("Amount must be between $1 and $1,000.");
  if (input.kind === "SUBSCRIPTION" && input.interval === "ONE_TIME") throw new AdminError("Subscriptions need a MONTH or YEAR interval.");
  if (input.kind !== "SUBSCRIPTION" && input.interval !== "ONE_TIME") throw new AdminError("Gifts and passes are one-time prices.");
  const config = await getMonetizationConfig();

  // Gift checkout finds prices by month count and always grants Companion.
  if (input.kind === "GIFT") {
    if (input.plan !== "COMPANION") throw new AdminError("Gifts are only available for Companion.");
    const allowed = config.pricing.prices.filter((p) => p.kind === "GIFT").map((p) => p.months);
    if (!input.months || !allowed.includes(input.months)) throw new AdminError(`Choose the gift length: ${allowed.join(", ")} months.`);
  }

  const plan = await withRls(adminCtx(adminId), (tx) => tx.plan.findUnique({ where: { code: input.plan } }));
  if (!plan) throw new AdminError("Plan not found.", 404);
  // Check the replacement before creating anything in Stripe.
  if (input.replacesLookupKey) {
    const old = await withRls(adminCtx(adminId), (tx) => tx.priceOption.findUnique({ where: { lookupKey: input.replacesLookupKey } }));
    if (!old) throw new AdminError("The price to replace wasn't found.", 404);
    if ((old.kind === "GIFT" || input.kind === "GIFT") && (old.kind !== input.kind || old.months !== input.months)) {
      throw new AdminError("A gift price can only replace a gift price of the same length.");
    }
  }
  const productId = input.kind === "GIFT" ? "myalongside_companion_gift" : plan.stripeProductId;
  if (!productId) throw new AdminError("Run scripts/stripe-sync.ts first so the plan has a Stripe product.", 409);

  const lookupKey = `${input.plan.toLowerCase()}_${input.kind.toLowerCase()}_${input.interval.toLowerCase()}_${input.amountCents}_${Date.now().toString(36)}`;
  const price = await getStripe().prices.create({
    product: productId,
    currency: config.pricing.currency,
    unit_amount: input.amountCents,
    lookup_key: lookupKey,
    nickname: input.label,
    ...(input.interval === "ONE_TIME" ? {} : { recurring: { interval: input.interval === "YEAR" ? "year" : "month" } }),
    metadata: { plan: input.plan, kind: input.kind, createdBy: adminId },
  });

  return withRls(adminCtx(adminId), async (tx) => {
    const created = await tx.priceOption.create({
      data: {
        planId: plan.id,
        lookupKey,
        kind: input.kind,
        amountCents: input.amountCents,
        interval: input.interval,
        label: input.label.slice(0, 80),
        months: input.months ?? null,
        durationDays: input.durationDays ?? null,
        pickable: input.pickable ?? false,
        isDefault: input.isDefault ?? false,
        stripePriceId: price.id,
      },
    });
    if (input.replacesLookupKey) {
      // Local deactivation only. The old Stripe Price is untouched, so existing subscribers are unaffected.
      await tx.priceOption.update({ where: { lookupKey: input.replacesLookupKey }, data: { active: false, isDefault: false } });
    }
    await writeAuditLogTx(tx, { userId: adminId, action: "SETTINGS_PRICE_CREATED", resource: "PriceOption", resourceId: created.id, afterState: { lookupKey, amountCents: input.amountCents, replaces: input.replacesLookupKey ?? null } });
    return created;
  });
}

export async function setPriceActive(adminId: string, lookupKey: string, active: boolean) {
  await withRls(adminCtx(adminId), async (tx) => {
    const p = await tx.priceOption.findUnique({ where: { lookupKey } });
    if (!p) throw new AdminError("Price not found.", 404);
    if (p.isLegacy && active) throw new AdminError("The legacy price can't be offered to new customers.");
    await tx.priceOption.update({ where: { id: p.id }, data: { active } });
    await writeAuditLogTx(tx, { userId: adminId, action: "SETTINGS_PRICE_TOGGLED", resource: "PriceOption", resourceId: p.id, beforeState: { active: p.active }, afterState: { active } });
  });
}

// ── Sponsors & codes ──────────────────────────────────────────────────────────

export async function listSponsors(adminId: string) {
  return withRls(adminCtx(adminId), (tx) =>
    tx.sponsor.findMany({ orderBy: { createdAt: "desc" }, include: { codes: { orderBy: { createdAt: "desc" } } } })
  ).then((rows) => rows.map((s: any) => ({ ...s, reportTokenHash: undefined, hasReportToken: Boolean(s.reportTokenHash) })));
}

function newReportToken() {
  return crypto.randomBytes(24).toString("base64url");
}

export async function createSponsor(adminId: string, input: { name: string; kind: string; contactEmail?: string }) {
  const token = newReportToken();
  const sponsor = await withRls(adminCtx(adminId), async (tx) => {
    const s = await tx.sponsor.create({ data: { name: input.name.slice(0, 200), kind: input.kind.slice(0, 40), contactEmail: input.contactEmail ?? null, reportTokenHash: sha256Hex(token) } });
    await writeAuditLogTx(tx, { userId: adminId, action: "BILLING_SPONSOR_CREATED", resource: "Sponsor", resourceId: s.id });
    return s;
  });
  // The report token is shown once; only its hash is stored.
  return { id: sponsor.id, reportToken: token };
}

export async function rotateSponsorToken(adminId: string, sponsorId: string) {
  const token = newReportToken();
  await withRls(adminCtx(adminId), async (tx) => {
    await tx.sponsor.update({ where: { id: sponsorId }, data: { reportTokenHash: sha256Hex(token) } });
    await writeAuditLogTx(tx, { userId: adminId, action: "BILLING_SPONSOR_TOKEN_ROTATED", resource: "Sponsor", resourceId: sponsorId });
  });
  return { reportToken: token };
}

export async function createSponsorCode(adminId: string, sponsorId: string, input: { code?: string; planCode: "COMPANION" | "GUIDE"; monthsGranted: number; seatCount: number; expiresAt: Date }) {
  if (input.seatCount < 1 || input.seatCount > 10_000) throw new AdminError("Seats must be 1–10,000.");
  if (input.monthsGranted < 1 || input.monthsGranted > 12) throw new AdminError("Months must be 1–12.");
  const code = input.code ? normalizeCode(input.code) : generateCode("SPONSOR", 2, 4);
  if (!/^[A-Z0-9-]{4,40}$/.test(code)) throw new AdminError("Codes may use letters, numbers and dashes (4–40).");
  return withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.sponsorCode.create({ data: { sponsorId, code, planCode: input.planCode, monthsGranted: input.monthsGranted, seatCount: input.seatCount, expiresAt: input.expiresAt } });
    await writeAuditLogTx(tx, { userId: adminId, action: "BILLING_SPONSOR_CODE_CREATED", resource: "SponsorCode", resourceId: c.id, afterState: { seatCount: c.seatCount, monthsGranted: c.monthsGranted } });
    return c;
  });
}

export async function updateSponsorCode(adminId: string, codeId: string, data: { active?: boolean; seatCount?: number; expiresAt?: Date }) {
  await withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.sponsorCode.findUnique({ where: { id: codeId } });
    if (!c) throw new AdminError("Code not found.", 404);
    if (data.seatCount !== undefined && data.seatCount < c.seatsUsed) throw new AdminError("Seats can't go below the number already redeemed.");
    await tx.sponsorCode.update({ where: { id: c.id }, data });
    await writeAuditLogTx(tx, { userId: adminId, action: "BILLING_SPONSOR_CODE_UPDATED", resource: "SponsorCode", resourceId: c.id, beforeState: { active: c.active, seatCount: c.seatCount, expiresAt: c.expiresAt.toISOString() }, afterState: data as any });
  });
}

export async function listGifts(adminId: string) {
  return withRls(adminCtx(adminId), async (tx) => {
    const rows = await tx.giftCode.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
    // Never expose codes in the console list — the hint is enough for support.
    return rows.map((g: any) => ({ id: g.id, codeHint: g.codeHint, months: g.months, amountCents: g.amountCents, status: g.status, purchaserUserId: g.purchaserUserId, redeemed: Boolean(g.redeemedAt), expiresAt: g.expiresAt, createdAt: g.createdAt }));
  });
}

// ── Scholarship pool ──────────────────────────────────────────────────────────

export async function scholarshipOverview(adminId: string) {
  return withRls(adminCtx(adminId), async (tx) => {
    const [pending, ledger, balance] = await Promise.all([
      tx.scholarshipRequest.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" } }),
      tx.scholarshipPoolEntry.findMany({ orderBy: { createdAt: "desc" }, take: 100 }),
      poolBalanceCents(tx),
    ]);
    return { pending, ledger: ledger.map((e: any) => ({ ...e, sourceUserId: undefined })), balanceCents: balance };
  });
}

export async function adjustPool(adminId: string, amountCents: number, note: string) {
  if (!Number.isInteger(amountCents) || amountCents === 0) throw new AdminError("Enter a non-zero amount in cents.");
  if (note.trim().length < 5) throw new AdminError("A note is required.");
  await withRls(adminCtx(adminId), async (tx) => {
    const e = await tx.scholarshipPoolEntry.create({ data: { type: "ADJUSTMENT", amountCents, idempotencyKey: `admin-adjust:${crypto.randomUUID()}`, note: note.slice(0, 300), createdById: adminId } });
    await writeAuditLogTx(tx, { userId: adminId, action: "BILLING_POOL_ADJUSTED", resource: "ScholarshipPoolEntry", resourceId: e.id, metadata: { amountCents, note } });
  });
}
