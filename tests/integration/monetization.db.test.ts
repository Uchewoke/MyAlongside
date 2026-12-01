/**
 * Integration tests against a REAL Postgres with all migrations applied
 * (including the RLS policies). Skipped unless MONETIZATION_TEST_DATABASE_URL
 * is set, and refuses to run against anything but localhost.
 *
 * The DB role must be a non-superuser WITHOUT BYPASSRLS that owns the tables
 * (mirrors production). See docs/monetization/LAUNCH.md for the 2-minute setup.
 */
import crypto from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.MONETIZATION_TEST_DATABASE_URL;
const enabled = Boolean(URL_);
if (URL_) {
  const host = new URL(URL_).hostname;
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error(`Refusing to run DB tests against non-local host ${host}`);
  // Set BEFORE any module loads .env, so nothing real (DB, Stripe, email) can be picked up.
  process.env.DATABASE_URL = URL_;
  process.env.STRIPE_SECRET_KEY = "sk_test_fake_never_used";
  process.env.RESEND_API_KEY = "";
  process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");
  process.env.FILE_URL_SIGNING_KEY = "integration-test-signing-key-32-chars-min";
  process.env.CREDENTIAL_STORAGE_DIR = `${process.env.TEMP ?? "/tmp"}/ma-int-docs`;
}

const run = crypto.randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}`;

const balanceTxns: Record<string, { id: string; metadata: any }[]> = {};

const stripe = {
  subscriptions: { retrieve: vi.fn() },
  charges: { retrieve: vi.fn() },
  transfers: {
    create: vi.fn(async (args: any) => ({ id: `tr_${run}_${args.metadata.payoutId}` })),
    list: vi.fn(async () => ({ data: [] as any[] })),
  },
  customers: {
    // A fresh id per call, like Stripe once an idempotency key has expired.
    // Remembered per customer so listBalanceTransactions can find them.
    createBalanceTransaction: vi.fn(async (customer: string, params: any) => {
      const t = { id: `cbtxn_${crypto.randomUUID()}`, metadata: params?.metadata ?? {} };
      (balanceTxns[customer] ??= []).push(t);
      return t;
    }),
    listBalanceTransactions: vi.fn(async (customer: string) => ({ data: balanceTxns[customer] ?? [] })),
    create: vi.fn(async () => ({ id: `cus_${crypto.randomUUID()}` })),
  },
};

let M: any; // lazily-imported modules

describe.skipIf(!enabled)("monetization against Postgres (RLS on)", () => {
  beforeAll(async () => {
    M = {
      prisma: (await import("../../backend/src/lib/prisma")).prisma,
      rls: await import("../../backend/src/lib/rls"),
      settings: await import("../../backend/src/lib/platform-settings"),
      stripeLib: await import("../../backend/src/lib/stripe"),
      webhooks: await import("../../backend/src/services/billing/stripe-webhooks"),
      billing: await import("../../backend/src/services/billing/billing.service"),
      entitlements: await import("../../backend/src/services/billing/entitlements"),
      earnings: await import("../../backend/src/services/payouts/earnings.service"),
      payouts: await import("../../backend/src/services/payouts/payouts.service"),
      cred: await import("../../backend/src/services/credentialing/credentialing.service"),
      credJobs: await import("../../backend/src/services/credentialing/jobs"),
    };
    M.stripeLib.setStripeClientForTests(stripe);
    const { withRls, SYSTEM } = M.rls;
    await withRls(SYSTEM, async (tx: any) => {
      for (const f of ["pricing_v2", "credentialing_v2", "mentor_payouts"]) {
        await tx.platformSetting.upsert({ where: { key: `flag:${f}` }, create: { key: `flag:${f}`, value: true }, update: { value: true } });
      }
      // Leave no open batch from a previous run.
      await tx.payoutBatch.updateMany({ where: { status: { in: ["DRAFT", "APPROVED", "EXECUTING"] } }, data: { status: "FAILED" } });
      // Catalog rows used below (idempotent).
      for (const [code, i] of [["FIRST_STEPS", 0], ["COMPANION", 1], ["GUIDE", 2], ["JOURNEY_PASS", 3]] as const) {
        await tx.plan.upsert({ where: { code }, create: { code, name: code, description: code, entitlements: {}, sortOrder: i }, update: {} });
      }
    });
    M.settings.invalidateSettingsCache();
  });

  afterAll(async () => {
    await M?.prisma.$disconnect();
  });

  async function user(role: "SEEKER" | "MENTOR", createdAt = new Date()) {
    return M.prisma.user.create({ data: { email: `${crypto.randomUUID()}@test.local`, passwordHash: "x", name: `${role} ${run}`, role, createdAt } });
  }

  async function price(lookupKey: string, plan: string, amountCents: number) {
    return M.rls.withRls(M.rls.SYSTEM, async (tx: any) => {
      const p = await tx.plan.findUniqueOrThrow({ where: { code: plan } });
      return tx.priceOption.upsert({
        where: { lookupKey: id(lookupKey) },
        create: { planId: p.id, lookupKey: id(lookupKey), kind: "SUBSCRIPTION", amountCents, interval: "MONTH", label: lookupKey, stripePriceId: id(`price_${lookupKey}`) },
        update: {},
      });
    });
  }

  /** Run `fn` with a fake email provider. Returns the emails it accepted. Nothing leaves this machine. */
  async function withEmail(accepts: (to: string) => boolean, fn: () => Promise<unknown>) {
    const accepted: { to: string; subject: string }[] = [];
    const saved = { fetch: globalThis.fetch, key: process.env.RESEND_API_KEY, from: process.env.EMAIL_FROM };
    process.env.RESEND_API_KEY = "re_fake_never_used";
    process.env.EMAIL_FROM = "MyAlongside <test@test.local>";
    globalThis.fetch = (async (url: any, init: any) => {
      if (String(url) !== "https://api.resend.com/emails") throw new Error(`Unexpected request: ${url}`);
      const { to, subject } = JSON.parse(init.body);
      if (!accepts(to[0])) return new Response("rejected", { status: 500 });
      accepted.push({ to: to[0], subject });
      return new Response("{}", { status: 200 });
    }) as any;
    try {
      await fn();
    } finally {
      globalThis.fetch = saved.fetch;
      process.env.RESEND_API_KEY = saved.key ?? "";
      if (saved.from === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = saved.from;
    }
    return accepted;
  }

  // ── RLS ─────────────────────────────────────────────────────────────────────

  describe("row level security", () => {
    it("the app's DB role cannot bypass RLS", async () => {
      const rows = await M.prisma.$queryRaw`SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user`;
      expect(rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
    });

    it("a mentor cannot read another mentor's earnings or credential records", async () => {
      const { withRls, SYSTEM } = M.rls;
      const [a, b] = [id("mentorA"), id("mentorB")];
      await withRls(SYSTEM, async (tx: any) => {
        for (const m of [a, b]) {
          await tx.earningEvent.create({ data: { mentorId: m, type: "COMPANION_ACTIVE", amountCents: 250, periodMonth: "2026-01", idempotencyKey: id(`rls-${m}`), availableAt: new Date() } });
          await tx.externalCredential.create({ data: { userId: m, credentialType: "LPC", issuingBody: "Board", credentialNumberEnc: "v1:x:y:z", expiresAt: new Date(Date.now() + 1e10), documentKey: `credentials/${m}/doc.pdf` } });
        }
      });
      const asA = { role: "MENTOR", userId: a };
      const earnings = await withRls(asA, (tx: any) => tx.earningEvent.findMany({ where: { mentorId: { in: [a, b] } } }));
      expect(earnings.map((e: any) => e.mentorId)).toEqual([a]);
      const creds = await withRls(asA, (tx: any) => tx.externalCredential.findMany({ where: { userId: { in: [a, b] } } }));
      expect(creds.map((c: any) => c.userId)).toEqual([a]);
      // Even asking for B's rows by id returns nothing.
      const bCred = await withRls(SYSTEM, (tx: any) => tx.externalCredential.findFirst({ where: { userId: b } }));
      await expect(M.cred.credentialDocumentUrl({ userId: a, isAdmin: false }, bCred.id, "peek")).rejects.toThrow(/not found/i);
    });

    it("outside withRls the tables look empty (fail closed)", async () => {
      expect(await M.prisma.earningEvent.count()).toBe(0);
      expect(await M.prisma.externalCredential.count()).toBe(0);
    });

    it("a user context can never write financial rows (even their own)", async () => {
      const m = id("writer");
      await expect(
        M.rls.withRls({ role: "MENTOR", userId: m }, (tx: any) =>
          tx.earningEvent.create({ data: { mentorId: m, type: "ADJUSTMENT", amountCents: 100000, periodMonth: "2026-01", idempotencyKey: id("selfpay"), availableAt: new Date() } })
        )
      ).rejects.toThrow(/row-level security/i);
    });

    it("AuditLog and the pool ledger are append-only", async () => {
      await expect(M.prisma.auditLog.deleteMany({ where: { action: "nothing" } })).resolves.toBeDefined(); // no rows → no trigger fire
      const row = await M.prisma.auditLog.create({ data: { action: "TEST", metadata: {} } });
      await expect(M.prisma.auditLog.update({ where: { id: row.id }, data: { action: "CHANGED" } })).rejects.toThrow(/append-only/);
      await expect(M.prisma.auditLog.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    });
  });

  // ── Sponsors ────────────────────────────────────────────────────────────────

  describe("sponsor codes", () => {
    it("counts seats, blocks over-redemption, and the sponsor report never reveals who redeemed", async () => {
      const token = crypto.randomBytes(24).toString("base64url");
      const { sha256Hex } = await import("../../backend/src/lib/secure-crypto");
      const code = `SP-${run}`.toUpperCase();
      await M.rls.withRls(M.rls.SYSTEM, async (tx: any) => {
        const s = await tx.sponsor.create({ data: { name: `Law Firm ${run}`, kind: "attorney", reportTokenHash: sha256Hex(token) } });
        await tx.sponsorCode.create({ data: { sponsorId: s.id, code, planCode: "COMPANION", monthsGranted: 3, seatCount: 1, expiresAt: new Date(Date.now() + 1e10) } });
      });
      const [u1, u2] = [await user("SEEKER"), await user("SEEKER")];
      const r = await M.billing.redeemCode(u1.id, code.toLowerCase());
      expect(r).toMatchObject({ plan: "COMPANION", months: 3 });
      await expect(M.billing.redeemCode(u2.id, code)).rejects.toThrow(/seats/);
      expect((await M.entitlements.getUserEntitlements(u1.id)).plan).toBe("COMPANION");

      // Public sponsor report through the real route.
      const express = (await import("express")).default;
      const app = express();
      app.use("/api/billing", (await import("../../backend/src/routes/billing.routes")).default);
      const server: Server = await new Promise((res) => {
        const s = app.listen(0, "127.0.0.1", () => res(s));
      });
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/billing/sponsor-report?token=${token}`);
      const body = await res.text();
      server.close();
      expect(res.status).toBe(200);
      expect(JSON.parse(body).codes[0]).toMatchObject({ seatCount: 1, seatsRedeemed: 1 });
      expect(body).not.toContain(u1.id);
      expect(body).not.toContain(u1.email);
    });
  });

  // ── Webhooks ────────────────────────────────────────────────────────────────

  describe("Stripe webhooks", () => {
    it("are idempotent: a redelivered invoice.paid creates one payment and one surplus credit", async () => {
      const seeker = await user("SEEKER");
      const p999 = await price("cyp999", "COMPANION", 999);
      const subId = id("sub");
      const remoteSub = {
        id: subId,
        status: "active",
        pause_collection: null,
        cancel_at_period_end: false,
        ended_at: null,
        current_period_start: Math.floor(Date.now() / 1000) - 86400,
        current_period_end: Math.floor(Date.now() / 1000) + 29 * 86400,
        metadata: { userId: seeker.id },
        customer: id("cus"),
        items: { data: [{ price: { id: p999.stripePriceId } }] },
      };
      stripe.subscriptions.retrieve.mockResolvedValue(remoteSub);
      const event = {
        id: id("evt_invoice"),
        type: "invoice.paid",
        data: {
          object: {
            id: id("in"),
            subscription: subId,
            amount_paid: 999,
            charge: id("ch"),
            payment_intent: id("pi"),
            status_transitions: { paid_at: Math.floor(Date.now() / 1000) },
            lines: { data: [{ period: { start: remoteSub.current_period_start, end: remoteSub.current_period_end } }] },
          },
        },
      };
      expect(await M.webhooks.processStripeEvent(event)).toBe("processed");
      expect(await M.webhooks.processStripeEvent(event)).toBe("duplicate");
      // Concurrent duplicate deliveries.
      const parallel = await Promise.all([M.webhooks.processStripeEvent({ ...event }), M.webhooks.processStripeEvent({ ...event })]);
      expect(parallel).toEqual(["duplicate", "duplicate"]);

      const { payments, surplus } = await M.rls.withRls(M.rls.SYSTEM, async (tx: any) => ({
        payments: await tx.subscriptionPayment.findMany({ where: { stripeInvoiceId: id("in") } }),
        surplus: await tx.scholarshipPoolEntry.findMany({ where: { idempotencyKey: `surplus:${id("in")}` } }),
      }));
      expect(payments).toHaveLength(1);
      expect(surplus).toHaveLength(1);
      expect(surplus[0].amountCents).toBe(400); // $9.99 − $5.99 funds the pool
      expect((await M.entitlements.getUserEntitlements(seeker.id)).plan).toBe("COMPANION");
    });

    it("a gift checkout delivered twice issues exactly one code", async () => {
      const buyer = await user("SEEKER");
      const gift = await M.rls.withRls(M.rls.SYSTEM, (tx: any) => tx.giftCode.create({ data: { purchaserUserId: buyer.id, months: 3, amountCents: 1797, expiresAt: new Date(Date.now() + 1e10) } }));
      const evt = { id: id("evt_gift"), type: "checkout.session.completed", data: { object: { id: id("cs_gift"), mode: "payment", payment_status: "paid", client_reference_id: buyer.id, customer: null, payment_intent: id("pi_gift"), metadata: { kind: "gift", userId: buyer.id, giftCodeId: gift.id } } } };
      await M.webhooks.processStripeEvent(evt);
      await M.webhooks.processStripeEvent({ ...evt, id: id("evt_gift_retry") }); // different event id, same session
      const after = await M.rls.withRls(M.rls.SYSTEM, (tx: any) => tx.giftCode.findUnique({ where: { id: gift.id } }));
      expect(after.status).toBe("ISSUED");
      const mine = await M.billing.listMyGifts(buyer.id);
      expect(mine[0].code).toMatch(/^GIFT-/);
      const redeemer = await user("SEEKER");
      await M.billing.redeemCode(redeemer.id, mine[0].code);
      await expect(M.billing.redeemCode((await user("SEEKER")).id, mine[0].code)).rejects.toThrow(/already been used/);
    });
  });

  // ── Earnings → payout → clawback ────────────────────────────────────────────

  describe("earnings, payouts and clawbacks end to end", () => {
    it("pays an active Companion mentee once, batches it, and claws back on refund", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const seeker = await user("SEEKER");
      const period = "2026-09";
      const start = new Date("2026-09-01T00:00:00Z");
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } }));
      const p599 = await price("c599", "COMPANION", 599);
      const sub = await withRls(SYSTEM, (tx: any) =>
        tx.subscription.create({ data: { userId: seeker.id, planId: p599.planId, priceOptionId: p599.id, status: "ACTIVE", source: "STRIPE", currentPeriodStart: start, currentPeriodEnd: new Date("2026-10-01T00:00:00Z") } })
      );
      const payment = await withRls(SYSTEM, (tx: any) =>
        tx.subscriptionPayment.create({ data: { subscriptionId: sub.id, userId: seeker.id, stripeInvoiceId: id("in_e2e"), stripeChargeId: id("ch_e2e"), amountCents: 599, periodStart: start, periodEnd: new Date("2026-10-01T00:00:00Z"), paidAt: start } })
      );
      const match = await M.prisma.match.create({ data: { seekerId: seeker.id, mentorId: mentor.id, status: "ACTIVE", activatedAt: start, createdAt: start, conversation: { create: {} } }, include: { conversation: true } });
      for (const day of [2, 9, 16]) {
        await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: seeker.id, content: "hi", createdAt: new Date(Date.UTC(2026, 8, day, 9)) } });
        await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: mentor.id, content: "here", createdAt: new Date(Date.UTC(2026, 8, day, 10)) } });
      }

      await M.earnings.finalizeMonth(period, new Date("2026-10-03T00:00:00Z"));
      await M.earnings.finalizeMonth(period, new Date("2026-10-04T00:00:00Z")); // idempotent re-run
      const events = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findMany({ where: { mentorId: mentor.id } }));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ type: "COMPANION_ACTIVE", amountCents: 250, status: "PENDING", paymentId: payment.id });
      expect(events[0].menteeAlias).toMatch(/^Mentee #/);

      // Refund while still pending → reversed, never paid.
      stripe.charges.retrieve.mockReset();
      await M.webhooks.processStripeEvent({ id: id("evt_refund"), type: "charge.refunded", data: { object: { id: id("ch_e2e"), refunded: true, amount_refunded: 599, payment_intent: null, invoice: id("in_e2e") } } });
      const reversed = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findUnique({ where: { id: events[0].id } }));
      expect(reversed.status).toBe("REVERSED");
    });

    it("executes a batch: pays ≥ $25 via an idempotent transfer, rolls over < $25, and claws back after payment", async () => {
      const { withRls, SYSTEM } = M.rls;
      const [rich, small] = [await user("MENTOR"), await user("MENTOR")];
      const seeker = await user("SEEKER");
      const p = await price("c599b", "COMPANION", 599);
      const sub = await withRls(SYSTEM, (tx: any) => tx.subscription.create({ data: { userId: seeker.id, planId: p.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 1e9) } }));
      const pay = await withRls(SYSTEM, (tx: any) => tx.subscriptionPayment.create({ data: { subscriptionId: sub.id, userId: seeker.id, stripeChargeId: id("ch_batch"), amountCents: 599, periodStart: new Date(), periodEnd: new Date(Date.now() + 1e9) } }));
      await withRls(SYSTEM, async (tx: any) => {
        for (const m of [rich, small]) {
          await tx.mentorCredentialProfile.create({ data: { userId: m.id, level: 3 } });
          await tx.mentorPayoutAccount.create({ data: { userId: m.id, stripeAccountId: id(`acct_${m.id}`), payoutsEnabled: true, detailsSubmitted: true, taxInfoComplete: true, payoutEligible: true } });
        }
        await tx.earningEvent.create({ data: { mentorId: rich.id, type: "GUIDE_SESSION", amountCents: 3000, status: "AVAILABLE", periodMonth: "2026-09", idempotencyKey: id("rich1"), availableAt: new Date(), paymentId: pay.id } });
        await tx.earningEvent.create({ data: { mentorId: small.id, type: "COMPANION_ACTIVE", amountCents: 1000, status: "AVAILABLE", periodMonth: "2026-09", idempotencyKey: id("small1"), availableAt: new Date() } });
      });

      const { batch, planned } = await M.payouts.createBatch("2026-09", "adminA");
      expect(planned.find((x: any) => x.mentorId === small.id)).toMatchObject({ status: "SKIP" });
      await expect(M.payouts.approveBatch("adminA", batch.id)).rejects.toThrow(/different admin/);
      await M.payouts.approveBatch("adminB", batch.id);
      const result = await M.payouts.executeBatch("adminB", batch.id);
      expect(result.failed).toBe(0);
      const call = stripe.transfers.create.mock.calls.find((c: any[]) => c[0].destination === id(`acct_${rich.id}`));
      expect(call[0]).toMatchObject({ amount: 3000, currency: "usd" });
      expect(call[1].idempotencyKey).toMatch(/^payout-/);

      const ev = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findMany({ where: { mentorId: { in: [rich.id, small.id] } } }));
      expect(ev.find((e: any) => e.mentorId === rich.id).status).toBe("PAID");
      expect(ev.find((e: any) => e.mentorId === small.id)).toMatchObject({ status: "AVAILABLE", payoutId: null }); // rolls over

      // Dispute after payout → negative clawback, available immediately, nets next time.
      stripe.charges.retrieve.mockResolvedValue({ id: id("ch_batch"), refunded: false, amount_refunded: 0, payment_intent: null, invoice: null });
      await M.webhooks.processStripeEvent({ id: id("evt_dispute"), type: "charge.dispute.created", data: { object: { id: id("dp"), charge: id("ch_batch") } } });
      const claw = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findMany({ where: { mentorId: rich.id, type: "CLAWBACK" } }));
      expect(claw).toHaveLength(1);
      expect(claw[0]).toMatchObject({ amountCents: -3000, status: "AVAILABLE" });
    });
  });

  // ── Live session video ──────────────────────────────────────────────────────

  describe("joining a live Guide session", () => {
    it("only the two participants get in, only inside the window, and both land in the same private room", async () => {
      const { withRls, SYSTEM } = M.rls;
      const live = await import("../../backend/src/services/billing/live-sessions.service");
      const video = await import("../../backend/src/services/billing/video-provider");
      const joins: { room: string; who: any }[] = [];
      video.setVideoProviderForTests({
        name: "daily",
        ensureRoom: async () => undefined,
        joinUrl: async (room: any, who: any) => {
          joins.push({ room: room.roomName, who });
          return `https://test.daily.co/${room.roomName}?t=${who.id}`;
        },
      });
      const guide = await user("MENTOR");
      const mentee = await M.prisma.user.create({ data: { email: `${crypto.randomUUID()}@test.local`, passwordHash: "x", name: "Jordan Lee", role: "SEEKER", settings: { general: { anonymousMode: true } } } });
      const stranger = await user("SEEKER");
      const gp = await price("g1999v", "GUIDE", 1999);
      const startsAt = new Date(Date.now() + 5 * 60_000);
      const session = await withRls(SYSTEM, async (tx: any) => {
        await tx.mentorCredentialProfile.create({ data: { userId: guide.id, level: 3 } });
        const sub = await tx.subscription.create({ data: { userId: mentee.id, planId: gp.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 2e9) } });
        return tx.liveSession.create({ data: { menteeId: mentee.id, mentorId: guide.id, subscriptionId: sub.id, startsAt, mode: "VIDEO" } });
      });

      await expect(live.joinSession(session.id, stranger.id)).rejects.toThrow(/not found/i);
      await expect(live.joinSession(session.id, mentee.id, new Date(startsAt.getTime() - 20 * 60_000))).rejects.toThrow(/You can join from/);
      await expect(live.joinSession(session.id, mentee.id, new Date(startsAt.getTime() + 2 * 3_600_000))).rejects.toThrow(/passed/);

      const [a, b] = await Promise.all([live.joinSession(session.id, mentee.id), live.joinSession(session.id, guide.id)]);
      expect(a.provider).toBe("daily");
      expect(new Set(joins.map((j) => j.room)).size).toBe(1); // concurrent joins → one room
      const stored = await withRls(SYSTEM, (tx: any) => tx.liveSession.findUnique({ where: { id: session.id } }));
      expect(stored.videoRoomName).toBe(joins[0].room);
      expect(stored.videoRoomName).not.toContain(session.id);
      expect(joins.find((j) => j.who.id === mentee.id)!.who).toMatchObject({ displayName: "Mentee", isHost: false });
      expect(joins.find((j) => j.who.id === guide.id)!.who).toMatchObject({ isHost: true });
      expect(a.url).not.toBe(b.url); // personal links

      const listed = await live.listMySessions(mentee.id);
      expect(listed[0]).not.toHaveProperty("videoRoomName");
      video.setVideoProviderForTests(null);
    });
  });

  describe("chat video calls", () => {
    it("are private to the match, shared by both people, refreshed on expiry, and never exposed by GET", async () => {
      const calls = await import("../../backend/src/services/video/chat-calls.service");
      const video = await import("../../backend/src/services/billing/video-provider");
      const { getConversation } = await import("../../backend/src/controllers/message.controller");
      const joins: { room: string; who: any; voiceOnly: boolean }[] = [];
      video.setVideoProviderForTests({
        name: "jaas",
        ensureRoom: async () => undefined,
        joinUrl: async (room: any, who: any) => {
          joins.push({ room: room.roomName, who, voiceOnly: room.voiceOnly });
          return `https://8x8.vc/app/${room.roomName}?jwt=${who.id}`;
        },
      });
      const mentor = await user("MENTOR");
      const seeker = await M.prisma.user.create({ data: { email: `${crypto.randomUUID()}@test.local`, passwordHash: "x", name: "Riley Park", role: "SEEKER", settings: { general: { displayNameMode: "first-name-only" } } } });
      const stranger = await user("SEEKER");
      const match = await M.prisma.match.create({ data: { seekerId: seeker.id, mentorId: mentor.id, status: "ACTIVE", conversation: { create: {} } }, include: { conversation: true } });
      const convId = match.conversation.id;

      await expect(calls.joinChatCall(convId, stranger.id)).rejects.toMatchObject({ status: 404 });

      const [a, b] = await Promise.all([calls.joinChatCall(convId, seeker.id), calls.joinChatCall(convId, mentor.id, { voiceOnly: true })]);
      expect(new Set(joins.map((j) => j.room)).size).toBe(1);
      expect(joins[0].room).toMatch(/^ma-[0-9a-f]{32}$/);
      expect(joins[0].room).not.toContain(convId);
      expect(joins.find((j) => j.who.id === seeker.id)!.who).toMatchObject({ displayName: "Riley", isHost: false });
      expect(joins.find((j) => j.who.id === mentor.id)).toMatchObject({ voiceOnly: true, who: { isHost: true } });
      expect(a.url).not.toBe(b.url);

      // An expiring room is replaced with a new one.
      await M.prisma.conversation.update({ where: { id: convId }, data: { callRoomExpiresAt: new Date(Date.now() + 60_000) } });
      await calls.joinChatCall(convId, seeker.id);
      expect(joins[joins.length - 1].room).not.toBe(joins[0].room);

      // GET /api/messages/:id never returns the room.
      let body: any;
      await getConversation(
        { params: { conversationId: convId }, auth: { sub: seeker.id, role: "SEEKER", jti: "j" } } as any,
        { status: () => ({ json: () => undefined }), json: (x: any) => { body = x; } } as any
      );
      expect(body.id).toBe(convId);
      expect(body).not.toHaveProperty("callRoomName");
      expect(JSON.stringify(body)).not.toContain(joins[joins.length - 1].room);

      // Ended matches can't call; with pricing_v2 on, a lapsed trial is paywalled.
      await M.prisma.match.update({ where: { id: match.id }, data: { status: "COMPLETED" } });
      await expect(calls.joinChatCall(convId, mentor.id)).rejects.toThrow(/ended/);
      const lapsed = await user("SEEKER", new Date(Date.now() - 60 * 86_400_000));
      const m2 = await M.prisma.match.create({ data: { seekerId: lapsed.id, mentorId: mentor.id, status: "ACTIVE", conversation: { create: {} } }, include: { conversation: true } });
      await expect(calls.joinChatCall(m2.conversation.id, lapsed.id)).rejects.toMatchObject({ status: 402, code: "PAYWALL" });
      video.setVideoProviderForTests(null);
    });
  });

  // ── Scholarships & jobs ─────────────────────────────────────────────────────

  describe("Pay It Forward scholarships", () => {
    it("auto-approves from a funded pool, grants a month, debits the ledger and counts toward 'months gifted'", async () => {
      const { withRls, SYSTEM } = M.rls;
      await withRls(SYSTEM, (tx: any) => tx.scholarshipPoolEntry.create({ data: { type: "DONATION", amountCents: 5000, idempotencyKey: id("donation") } }));
      const before = await withRls(SYSTEM, (tx: any) => M.billing.monthsGiftedInMonth(tx));
      const seeker = await user("SEEKER", new Date(Date.now() - 90 * 86_400_000));
      const r = await M.billing.requestScholarship(seeker.id, "Lost my job last month and can't cover it right now.");
      expect(r.status).toBe("APPROVED");
      expect((await M.entitlements.getUserEntitlements(seeker.id)).plan).toBe("COMPANION");
      expect(await withRls(SYSTEM, (tx: any) => M.billing.monthsGiftedInMonth(tx))).toBe(before + 1);
      await expect(M.billing.requestScholarship(seeker.id, "asking again for another month please")).rejects.toThrow(/active plan/);
    });
  });

  describe("job runner", () => {
    it("runs the nightly job end to end under its lease lock", async () => {
      const { JOBS } = await import("../../backend/src/jobs/run");
      const out: any = await JOBS.nightly(new Date());
      expect(out).toHaveProperty("released");
      expect(out).toHaveProperty("credentials");
    });
  });

  // ── Code-review fixes ───────────────────────────────────────────────────────

  describe("review #1: safety reports can't be used to freeze arbitrary mentors", () => {
    it("requires the reporter's own match, only auto-pauses after real contact, and caps reports per day", async () => {
      const quality = await import("../../backend/src/services/credentialing/quality.service");
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const stranger = await user("SEEKER");
      const mentee = await user("SEEKER");
      const match = await M.prisma.match.create({ data: { seekerId: mentee.id, mentorId: mentor.id, status: "ACTIVE", conversation: { create: {} } }, include: { conversation: true } });
      const paused = async () => (await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.findUnique({ where: { userId: mentor.id } })))?.matchingPaused ?? false;
      const report = (who: string, matchId: string) => quality.reportIncident(who, { mentorId: mentor.id, matchId, category: "other", description: "0123456789 something happened" });

      // The exact attack from the review: a stranger with no link to the mentor.
      await expect(report(stranger.id, match.id)).rejects.toMatchObject({ status: 404 });
      // The mentor can't report against themselves through the mentee's match.
      await expect(report(mentor.id, match.id)).rejects.toMatchObject({ status: 404 });
      expect(await paused()).toBe(false);

      // A match where the mentor never wrote: recorded, but no automatic pause.
      expect(await report(mentee.id, match.id)).toMatchObject({ autoPaused: false });
      expect(await paused()).toBe(false);

      // After real contact, a report pauses matching + payouts.
      await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: mentor.id, content: "hi" } });
      expect(await report(mentee.id, match.id)).toMatchObject({ autoPaused: true });
      expect(await paused()).toBe(true);

      // Daily cap.
      await report(mentee.id, match.id);
      await expect(report(mentee.id, match.id)).rejects.toMatchObject({ status: 429 });
    });
  });

  describe("review #3/#4: payouts survive concurrent refunds and crashed re-runs", () => {
    /** One mentor with a $40 AVAILABLE earning funded by a payment, in an APPROVED batch. */
    async function setupBatch(tag: string) {
      const { withRls, SYSTEM } = M.rls;
      await withRls(SYSTEM, (tx: any) => tx.payoutBatch.updateMany({ where: { status: { in: ["DRAFT", "APPROVED", "EXECUTING"] } }, data: { status: "FAILED" } }));
      const mentor = await user("MENTOR");
      const seeker = await user("SEEKER");
      const p = await price(`c599${tag}`, "COMPANION", 599);
      const ids = await withRls(SYSTEM, async (tx: any) => {
        const sub = await tx.subscription.create({ data: { userId: seeker.id, planId: p.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 1e9) } });
        const pay = await tx.subscriptionPayment.create({ data: { subscriptionId: sub.id, userId: seeker.id, stripeChargeId: id(`ch_${tag}`), amountCents: 599, periodStart: new Date(), periodEnd: new Date(Date.now() + 1e9) } });
        await tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } });
        await tx.mentorPayoutAccount.create({ data: { userId: mentor.id, stripeAccountId: id(`acct_${tag}`), payoutsEnabled: true, detailsSubmitted: true, taxInfoComplete: true, payoutEligible: true } });
        const funded = await tx.earningEvent.create({ data: { mentorId: mentor.id, type: "GUIDE_SESSION", amountCents: 3000, status: "AVAILABLE", periodMonth: "2026-08", idempotencyKey: id(`f_${tag}`), availableAt: new Date(), paymentId: pay.id } });
        await tx.earningEvent.create({ data: { mentorId: mentor.id, type: "COMPANION_ACTIVE", amountCents: 1000, status: "AVAILABLE", periodMonth: "2026-08", idempotencyKey: id(`o_${tag}`), availableAt: new Date() } });
        return { fundedId: funded.id };
      });
      const { batch } = await M.payouts.createBatch("2026-08", "adminA");
      await M.payouts.approveBatch("adminB", batch.id);
      const refund = () =>
        M.webhooks.processStripeEvent({ id: id(`evt_refund_${tag}`), type: "charge.refunded", data: { object: { id: id(`ch_${tag}`), refunded: true, amount_refunded: 599, payment_intent: null, invoice: null } } });
      return { mentor, batch, refund, ...ids };
    }

    it("a refund landing mid-transfer becomes a clawback instead of being lost", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { mentor, batch, refund, fundedId } = await setupBatch("mid");
      stripe.transfers.list.mockResolvedValue({ data: [] });
      stripe.transfers.create.mockImplementationOnce(async (args: any) => {
        await refund(); // the webhook arrives while Stripe is processing the transfer
        return { id: id("tr_mid"), ...args };
      });

      const result = await M.payouts.executeBatch("adminB", batch.id);
      expect(result).toMatchObject({ paid: 1, failed: 0, unresolved: 0 });
      const events = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findMany({ where: { mentorId: mentor.id } }));
      // The $30 that was in the transfer stays PAID (the money left)…
      expect(events.find((e: any) => e.id === fundedId).status).toBe("PAID");
      // …and is netted off the next payout.
      const claw = events.filter((e: any) => e.type === "CLAWBACK");
      expect(claw).toHaveLength(1);
      expect(claw[0]).toMatchObject({ amountCents: -3000, status: "AVAILABLE", reversesEventId: fundedId });
    });

    it("re-running after a crash never pays twice: same frozen amount, same key, existing transfer reused", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { mentor, batch, refund } = await setupBatch("crash");
      stripe.transfers.create.mockClear();
      stripe.transfers.list.mockResolvedValue({ data: [] });
      // Run 1: the response is lost (network error) — outcome unknown.
      stripe.transfers.create.mockRejectedValueOnce(Object.assign(new Error("socket hang up"), { type: "StripeConnectionError" }));
      expect(await M.payouts.executeBatch("adminB", batch.id)).toMatchObject({ unresolved: 1, paid: 0 });
      const payout = await withRls(SYSTEM, (tx: any) => tx.payout.findFirst({ where: { batchId: batch.id, mentorId: mentor.id } }));
      expect(payout).toMatchObject({ status: "PENDING", amountCents: 4000 });
      expect(payout.transferStartedAt).not.toBeNull();
      expect((await withRls(SYSTEM, (tx: any) => tx.payoutBatch.findUnique({ where: { id: batch.id } }))).status).toBe("EXECUTING");

      // A refund arrives between the runs — the scenario that used to change the key.
      await refund();

      // Run 2: same amount and the same key, even though AVAILABLE changed.
      expect(await M.payouts.executeBatch("adminB", batch.id)).toMatchObject({ paid: 1 });
      const [first, second] = stripe.transfers.create.mock.calls;
      expect(second[0].amount).toBe(first[0].amount);
      expect(second[1].idempotencyKey).toBe(first[1].idempotencyKey);
      expect(second[1].idempotencyKey).toBe(`payout-${payout.id}`);
      expect(await withRls(SYSTEM, (tx: any) => tx.earningEvent.count({ where: { mentorId: mentor.id, type: "CLAWBACK" } }))).toBe(1);
    });

    it("a re-run finds the transfer Stripe already made and doesn't create another", async () => {
      const { batch } = await setupBatch("found");
      stripe.transfers.create.mockClear();
      stripe.transfers.create.mockRejectedValueOnce(Object.assign(new Error("timeout"), { type: "StripeAPIError" }));
      await M.payouts.executeBatch("adminB", batch.id);
      stripe.transfers.list.mockResolvedValueOnce({ data: [{ id: id("tr_already") }] });
      expect(await M.payouts.executeBatch("adminB", batch.id)).toMatchObject({ paid: 1 });
      expect(stripe.transfers.create).toHaveBeenCalledTimes(1);
      stripe.transfers.list.mockResolvedValue({ data: [] });
    });
  });

  describe("review #5: recertification pauses are separate from incident pauses", () => {
    it("recertifying lifts the pause; resolving an incident doesn't", async () => {
      const { withRls, SYSTEM } = M.rls;
      const jobs = M.credJobs;
      const quality = await import("../../backend/src/services/credentialing/quality.service");
      const { loadMentorEligibility } = await import("../../backend/src/services/matching/eligibility");
      const mentor = await user("MENTOR");
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 1, recertDueAt: new Date(Date.now() - 86_400_000) } }));
      const profile = () => withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.findUnique({ where: { userId: mentor.id } }));
      const blocked = async () => (await loadMentorEligibility([mentor.id])).get(mentor.id)!.matchingPaused;

      await jobs.recertificationJob();
      expect(await profile()).toMatchObject({ recertPaused: true, matchingPaused: false });
      expect(await blocked()).toBe(true);

      // An incident opened and found unsubstantiated must NOT lift the recert pause.
      const mentee = await user("SEEKER");
      const match = await M.prisma.match.create({ data: { seekerId: mentee.id, mentorId: mentor.id, status: "ACTIVE", conversation: { create: {} } }, include: { conversation: true } });
      await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: mentor.id, content: "hello" } });
      const { id: incidentId } = await quality.reportIncident(mentee.id, { mentorId: mentor.id, matchId: match.id, category: "other", description: "a report that will be dismissed" });
      await quality.adminUpdateIncident("adminA", incidentId, "UNSUBSTANTIATED", "nothing found");
      expect(await profile()).toMatchObject({ recertPaused: true, matchingPaused: false });
      expect(await blocked()).toBe(true);

      // Recertify: refresher modules + a fresh clear background check.
      await withRls(SYSTEM, async (tx: any) => {
        const core = await tx.trainingModule.findMany({ where: { tier: "CORE", active: true } });
        for (const m of core) {
          await tx.trainingCompletion.upsert({
            where: { userId_moduleId: { userId: mentor.id, moduleId: m.id } },
            create: { userId: mentor.id, moduleId: m.id, moduleVersion: m.version, scorePercent: 100, passed: true },
            update: { passed: true, completedAt: new Date() },
          });
        }
        await tx.backgroundCheck.create({ data: { userId: mentor.id, provider: "mock", status: "CLEAR", isRecheck: true } });
      });
      await jobs.recertificationJob();
      const after = await profile();
      expect(after.recertPaused).toBe(false);
      expect(after.recertDueAt.getTime()).toBeGreaterThan(Date.now());
      expect(await blocked()).toBe(false);
    });
  });

  describe("review #6: reopening a match", () => {
    const call = async (fn: any, req: any) => {
      const out: any = { status: 200 };
      await fn(req, { status: (c: number) => ((out.status = c), { json: (b: any) => (out.body = b) }), json: (b: any) => (out.body = b) });
      return out;
    };

    it("clears the old end date so the pair earns again", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { updateMatchStatus } = await import("../../backend/src/controllers/match.controller");
      const mentor = await user("MENTOR");
      const seeker = await user("SEEKER");
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } }));
      const p = await price("c599reopen", "COMPANION", 599);
      await withRls(SYSTEM, (tx: any) => tx.subscription.create({ data: { userId: seeker.id, planId: p.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 1e9) } }));
      const longAgo = new Date(Date.now() - 120 * 86_400_000);
      const match = await M.prisma.match.create({ data: { seekerId: seeker.id, mentorId: mentor.id, status: "COMPLETED", createdAt: longAgo, activatedAt: longAgo, endedAt: new Date(longAgo.getTime() + 7 * 86_400_000), conversation: { create: {} } } });

      const res = await call(updateMatchStatus, { params: { id: match.id }, body: { status: "ACTIVE" }, auth: { sub: seeker.id, role: "SEEKER", jti: "j" } });
      expect(res.status).toBe(200);
      expect(res.body.endedAt).toBeNull();

      const { pairs } = await M.earnings.evaluateMonth(M.billing.monthKey(new Date()), mentor.id);
      expect(pairs.map((x: any) => x.menteeId)).toContain(seeker.id);
    });

    it("re-checks the mentor's level and caps when a match becomes active again", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { updateMatchStatus } = await import("../../backend/src/controllers/match.controller");
      const mentor = await user("MENTOR");
      const seeker = await user("SEEKER");
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } }));
      const gp = await price("g1999reopen", "GUIDE", 1999);
      await withRls(SYSTEM, (tx: any) => tx.subscription.create({ data: { userId: seeker.id, planId: gp.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 1e9) } }));
      // e.g. paused after the mentor lost Credentialed Guide status
      const match = await M.prisma.match.create({ data: { seekerId: seeker.id, mentorId: mentor.id, status: "PAUSED", activatedAt: new Date() } });
      const res = await call(updateMatchStatus, { params: { id: match.id }, body: { status: "ACTIVE" }, auth: { sub: seeker.id, role: "SEEKER", jti: "j" } });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("LEVEL_TOO_LOW");
      expect((await M.prisma.match.findUnique({ where: { id: match.id } })).status).toBe("PAUSED");
    });
  });

  describe("review #7: simultaneous bookings", () => {
    it("two mentees booking the same slot at the same moment: exactly one wins", async () => {
      const { withRls, SYSTEM } = M.rls;
      const live = await import("../../backend/src/services/billing/live-sessions.service");
      const mentor = await user("MENTOR");
      const gp = await price("g1999race", "GUIDE", 1999);
      await withRls(SYSTEM, async (tx: any) => {
        await tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 3 } });
        for (let d = 0; d < 7; d++) await tx.mentorAvailability.create({ data: { mentorId: mentor.id, weekday: d, startMinute: 0, endMinute: 1440, timezone: "UTC" } });
      });
      const mentees = [];
      for (let i = 0; i < 2; i++) {
        const s = await user("SEEKER");
        await withRls(SYSTEM, (tx: any) => tx.subscription.create({ data: { userId: s.id, planId: gp.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 2e9) } }));
        await M.prisma.match.create({ data: { seekerId: s.id, mentorId: mentor.id, status: "ACTIVE", activatedAt: new Date() } });
        mentees.push(s);
      }
      // Several rounds to make the race reliable: tomorrow 10:00, 11:00, … UTC.
      const base = new Date();
      base.setUTCDate(base.getUTCDate() + 1);
      base.setUTCHours(10, 0, 0, 0);
      for (let round = 0; round < 2; round++) {
        const startsAt = new Date(base.getTime() + round * 3_600_000);
        const results = await Promise.allSettled(mentees.map((m) => live.bookSession({ menteeId: m.id, mentorId: mentor.id, startsAt, mode: "VIDEO" })));
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
      }
      const booked = await withRls(SYSTEM, (tx: any) => tx.liveSession.count({ where: { mentorId: mentor.id, status: "BOOKED" } }));
      expect(booked).toBe(2);
    });
  });

  describe("review #8: vendor events can't override a reviewer", () => {
    it("ignores late vendor results once a person owns the check, but still applies them while pending", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const mk = (status: string, rpt: string) =>
        withRls(SYSTEM, (tx: any) => tx.backgroundCheck.create({ data: { userId: mentor.id, provider: "mock", status, vendorReportId: id(rpt), vendorCandidateId: id(`cand_${rpt}`) } }));
      const statusOf = async (c: any) => (await withRls(SYSTEM, (tx: any) => tx.backgroundCheck.findUnique({ where: { id: c.id } }))).status;
      const step = async () => (await withRls(SYSTEM, (tx: any) => tx.credentialStep.findUnique({ where: { userId_key: { userId: mentor.id, key: "background_check" } } })))?.status;

      // Final adverse action taken, step FAILED…
      const final = await mk("ADVERSE_FINAL", "rpt_final");
      await withRls(SYSTEM, (tx: any) => M.cred.setStep(tx, mentor.id, "background_check", "FAILED", { reviewerId: "adminA" }));
      // …then the vendor sends 'clear' under a new event id (the review's scenario).
      expect(await M.cred.applyBackgroundResult({ eventId: id("e1"), reportId: id("rpt_final"), result: "CLEAR" })).toBe("ignored");
      expect(await statusOf(final)).toBe("ADVERSE_FINAL");
      expect(await step()).toBe("FAILED");

      // A CONSIDER re-send can't knock PRE_ADVERSE_SENT back and restart the FCRA wait.
      const pre = await mk("PRE_ADVERSE_SENT", "rpt_pre");
      expect(await M.cred.applyBackgroundResult({ eventId: id("e2"), reportId: id("rpt_pre"), result: "CONSIDER" })).toBe("ignored");
      expect(await statusOf(pre)).toBe("PRE_ADVERSE_SENT");

      // The ignored event is visible to reviewers.
      const audit = await M.prisma.auditLog.findFirst({ where: { action: "CREDENTIAL_BG_VENDOR_UPDATE_IGNORED", resourceId: final.id } });
      expect(audit?.metadata).toMatchObject({ currentStatus: "ADVERSE_FINAL", vendorResult: "CLEAR" });

      // Normal flow still works while the vendor owns the check.
      const pending = await mk("PENDING", "rpt_pending");
      expect(await M.cred.applyBackgroundResult({ eventId: id("e3"), reportId: id("rpt_pending"), result: "CLEAR" })).toBe("processed");
      expect(await statusOf(pending)).toBe("CLEAR");
      expect(await step()).toBe("PASSED");
    });
  });

  describe("review #9: out-of-order Stripe events", () => {
    it("stale subscription and payment-failed events can't roll a plan back", async () => {
      const { withRls, SYSTEM } = M.rls;
      const seeker = await user("SEEKER");
      const p = await price("c599order", "COMPANION", 599);
      const subId = id("sub_order");
      const remote = (status: string) => ({
        id: subId,
        status,
        pause_collection: null,
        cancel_at_period_end: false,
        ended_at: status === "canceled" ? Math.floor(Date.now() / 1000) : null,
        current_period_start: Math.floor(Date.now() / 1000) - 86400,
        current_period_end: Math.floor(Date.now() / 1000) + 29 * 86400,
        metadata: { userId: seeker.id },
        customer: id("cus_order"),
        items: { data: [{ price: { id: p.stripePriceId } }] },
      });
      const stored = async () => (await withRls(SYSTEM, (tx: any) => tx.subscription.findUnique({ where: { stripeSubscriptionId: subId } }))).status;

      // Current truth at Stripe: canceled (that event was already applied).
      stripe.subscriptions.retrieve.mockResolvedValue(remote("canceled"));
      await M.webhooks.processStripeEvent({ id: id("evt_cancel"), type: "customer.subscription.deleted", data: { object: remote("canceled") } });
      expect(await stored()).toBe("CANCELED");
      // An older 'updated: active' event is retried late.
      await M.webhooks.processStripeEvent({ id: id("evt_stale"), type: "customer.subscription.updated", data: { object: remote("active") } });
      expect(await stored()).toBe("CANCELED");

      // A late payment_failed after the invoice was paid doesn't force PAST_DUE.
      stripe.subscriptions.retrieve.mockResolvedValue(remote("active"));
      await M.webhooks.processStripeEvent({ id: id("evt_reactivated"), type: "customer.subscription.updated", data: { object: remote("active") } });
      await M.webhooks.processStripeEvent({ id: id("evt_late_fail"), type: "invoice.payment_failed", data: { object: { id: id("in_late"), subscription: subId } } });
      expect(await stored()).toBe("ACTIVE");
      // …and a real failure (Stripe now says past_due) still shows up.
      stripe.subscriptions.retrieve.mockResolvedValue(remote("past_due"));
      await M.webhooks.processStripeEvent({ id: id("evt_real_fail"), type: "invoice.payment_failed", data: { object: { id: id("in_real"), subscription: subId } } });
      expect(await stored()).toBe("PAST_DUE");
    });
  });

  // ── Second review round ─────────────────────────────────────────────────────

  describe("review2 #1: sessions that already happened", () => {
    it("can't be canceled or turned into a no-show after the mentor confirmed; dispute still works", async () => {
      const { withRls, SYSTEM } = M.rls;
      const live = await import("../../backend/src/services/billing/live-sessions.service");
      const mentor = await user("MENTOR");
      const mentee = await user("SEEKER");
      const gp = await price("g1999late", "GUIDE", 1999);
      const s = await withRls(SYSTEM, async (tx: any) => {
        const sub = await tx.subscription.create({ data: { userId: mentee.id, planId: gp.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 2e9), liveSessionsUsed: 1 } });
        return tx.liveSession.create({
          data: { menteeId: mentee.id, mentorId: mentor.id, subscriptionId: sub.id, startsAt: new Date(Date.now() - 2 * 3_600_000), mode: "VIDEO", mentorConfirmedAt: new Date(), actualMinutes: 45, autoConfirmAt: new Date(Date.now() + 40 * 3_600_000) },
        });
      });
      await expect(live.cancelSession(s.id, mentee.id)).rejects.toMatchObject({ status: 409 });
      await expect(live.reportNoShow(s.id, mentee.id)).rejects.toThrow(/dispute it instead/);
      // review3 #9: the mentor gets wording meant for them, not the mentee's.
      await expect(live.reportNoShow(s.id, mentor.id)).rejects.toThrow(/You've already confirmed this session/);
      const still = await withRls(SYSTEM, (tx: any) => tx.liveSession.findUnique({ where: { id: s.id } }));
      expect(still.status).toBe("BOOKED");
      await live.disputeSession(s.id, mentee.id, "It didn't actually happen");
      expect((await withRls(SYSTEM, (tx: any) => tx.liveSession.findUnique({ where: { id: s.id } }))).status).toBe("DISPUTED");
    });
  });

  describe("review2 #2: months funded by two invoices", () => {
    it("refunding the second invoice of a mid-month billing cycle claws the earning back", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const seeker = await user("SEEKER");
      const start = new Date("2026-07-01T00:00:00Z");
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } }));
      const p = await price("c599split", "COMPANION", 599);
      const { invB } = await withRls(SYSTEM, async (tx: any) => {
        const sub = await tx.subscription.create({ data: { userId: seeker.id, planId: p.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date("2026-07-15T00:00:00Z"), currentPeriodEnd: new Date("2026-08-15T00:00:00Z") } });
        await tx.subscriptionPayment.create({ data: { subscriptionId: sub.id, userId: seeker.id, stripeChargeId: id("ch_splitA"), amountCents: 599, periodStart: new Date("2026-06-15T00:00:00Z"), periodEnd: new Date("2026-07-15T00:00:00Z") } });
        const b = await tx.subscriptionPayment.create({ data: { subscriptionId: sub.id, userId: seeker.id, stripeChargeId: id("ch_splitB"), amountCents: 599, periodStart: new Date("2026-07-15T00:00:00Z"), periodEnd: new Date("2026-08-15T00:00:00Z") } });
        return { invB: b };
      });
      const match = await M.prisma.match.create({ data: { seekerId: seeker.id, mentorId: mentor.id, status: "ACTIVE", activatedAt: start, createdAt: start, conversation: { create: {} } }, include: { conversation: true } });
      // Active in week 1 (invoice A) and weeks 3–4 (invoice B).
      for (const day of [2, 16, 23]) {
        await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: seeker.id, content: "hi", createdAt: new Date(Date.UTC(2026, 6, day, 9)) } });
        await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: mentor.id, content: "here", createdAt: new Date(Date.UTC(2026, 6, day, 10)) } });
      }
      await M.earnings.finalizeMonth("2026-07", new Date("2026-08-03T00:00:00Z"));
      const ev = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findFirst({ where: { mentorId: mentor.id, type: "COMPANION_ACTIVE" } }));
      expect(ev.metadata.paymentIds).toHaveLength(2);
      expect(ev.metadata.paymentIds).toContain(invB.id);

      await M.webhooks.processStripeEvent({ id: id("evt_refund_splitB"), type: "charge.refunded", data: { object: { id: id("ch_splitB"), refunded: true, amount_refunded: 599, payment_intent: null, invoice: null } } });
      expect((await withRls(SYSTEM, (tx: any) => tx.earningEvent.findUnique({ where: { id: ev.id } }))).status).toBe("REVERSED");
    });
  });

  describe("review2 #4: a background result that arrives before the check is saved", () => {
    it("isn't recorded, so the vendor's retry is applied instead of discarded as a duplicate", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const evt = { eventId: id("e_fast"), reportId: id("rpt_fast"), candidateId: id("cand_fast"), result: "CLEAR" as const };
      // Consent recorded and invite sent; the post-invite update (vendor ids) hasn't committed.
      const check = await withRls(SYSTEM, (tx: any) => tx.backgroundCheck.create({ data: { userId: mentor.id, provider: "mock", status: "CONSENT_PENDING" } }));

      // Vendor answers before our post-invite update commits.
      await expect(M.cred.applyBackgroundResult(evt)).rejects.toMatchObject({ status: 503 });
      expect(await withRls(SYSTEM, (tx: any) => tx.processedWebhookEvent.findUnique({ where: { id: `bg:${evt.eventId}` } }))).toBeNull();

      // The post-invite update commits; the vendor retries the same event.
      await withRls(SYSTEM, (tx: any) => tx.backgroundCheck.update({ where: { id: check.id }, data: { status: "PENDING", vendorReportId: evt.reportId, vendorCandidateId: evt.candidateId } }));
      expect(await M.cred.applyBackgroundResult(evt)).toBe("processed");
      expect((await withRls(SYSTEM, (tx: any) => tx.backgroundCheck.findUnique({ where: { id: check.id } }))).status).toBe("CLEAR");
      expect(await M.cred.applyBackgroundResult(evt)).toBe("duplicate");
    });
  });

  describe("review2 #5: quality-bonus share on refunds", () => {
    it("follows the bonus's hold, and includes retention bonuses", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const seeker = await user("SEEKER");
      const p = await price("c599bonus", "COMPANION", 599);
      const bonusRelease = new Date(Date.now() + 20 * 86_400_000);
      const { bonus } = await withRls(SYSTEM, async (tx: any) => {
        const sub = await tx.subscription.create({ data: { userId: seeker.id, planId: p.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 1e9) } });
        const pay = await tx.subscriptionPayment.create({ data: { subscriptionId: sub.id, userId: seeker.id, stripeChargeId: id("ch_bonus"), amountCents: 599, periodStart: new Date(), periodEnd: new Date(Date.now() + 1e9) } });
        const common = { mentorId: mentor.id, periodMonth: "2026-06", status: "PENDING", availableAt: bonusRelease, paymentId: pay.id };
        await tx.earningEvent.create({ data: { ...common, type: "COMPANION_ACTIVE", amountCents: 250, idempotencyKey: id("bonus_base") } });
        await tx.earningEvent.create({ data: { ...common, type: "RETENTION_BONUS", amountCents: 500, idempotencyKey: id("bonus_ret") } });
        const b = await tx.earningEvent.create({ data: { mentorId: mentor.id, periodMonth: "2026-06", status: "PENDING", availableAt: bonusRelease, type: "QUALITY_BONUS", amountCents: 75, idempotencyKey: id("bonus_q") } });
        return { bonus: b };
      });

      await M.webhooks.processStripeEvent({ id: id("evt_refund_bonus"), type: "charge.refunded", data: { object: { id: id("ch_bonus"), refunded: true, amount_refunded: 599, payment_intent: null, invoice: null } } });

      const cuts = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findMany({ where: { mentorId: mentor.id, type: "CLAWBACK", reversesEventId: bonus.id }, orderBy: { amountCents: "asc" } }));
      // 10% of the $5 retention bonus AND 10% of the $2.50 base.
      expect(cuts.map((c: any) => c.amountCents)).toEqual([-50, -25]);
      // Held until the bonus itself releases — not deducted from today's payout.
      for (const c of cuts) {
        expect(c.status).toBe("PENDING");
        expect(c.availableAt.getTime()).toBe(bonusRelease.getTime());
      }
    });
  });

  describe("review2 #7: scholarship approval for someone already paying", () => {
    it("closes the request instead of granting a second seat or spending the pool", async () => {
      const { withRls, SYSTEM } = M.rls;
      const seeker = await user("SEEKER");
      const p = await price("c599schol", "COMPANION", 599);
      const req = await withRls(SYSTEM, (tx: any) => tx.scholarshipRequest.create({ data: { userId: seeker.id, reason: "Recently lost my job and money is tight" } }));
      // While the request waits, they subscribe.
      await withRls(SYSTEM, (tx: any) => tx.subscription.create({ data: { userId: seeker.id, planId: p.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 1e9) } }));

      const result = await M.billing.reviewScholarship("adminA", req.id, "APPROVED");
      expect(result.status).toBe("DENIED");
      expect(result.reason).toMatch(/already has an active plan/);
      const after = await withRls(SYSTEM, async (tx: any) => ({
        request: await tx.scholarshipRequest.findUnique({ where: { id: req.id } }),
        seats: await tx.subscription.count({ where: { userId: seeker.id, source: "SCHOLARSHIP" } }),
        grants: await tx.scholarshipPoolEntry.count({ where: { scholarshipRequestId: req.id } }),
      }));
      expect(after).toMatchObject({ seats: 0, grants: 0 });
      expect(after.request.status).toBe("DENIED");
    });
  });

  describe("review2 #8: triage doesn't create pauses the report didn't justify", () => {
    it("UNDER_REVIEW leaves the pause alone; resolution only keeps pauses that were justified", async () => {
      const { withRls, SYSTEM } = M.rls;
      const quality = await import("../../backend/src/services/credentialing/quality.service");
      const mentor = await user("MENTOR");
      const paused = async () => (await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.findUnique({ where: { userId: mentor.id } })))?.matchingPaused ?? false;
      const mk = async (contacted: boolean) => {
        const mentee = await user("SEEKER");
        const m = await M.prisma.match.create({ data: { seekerId: mentee.id, mentorId: mentor.id, status: "ACTIVE", conversation: { create: {} } }, include: { conversation: true } });
        if (contacted) await M.prisma.message.create({ data: { conversationId: m.conversation.id, senderId: mentor.id, content: "hi" } });
        return quality.reportIncident(mentee.id, { mentorId: mentor.id, matchId: m.id, category: "other", description: "something to look at" });
      };

      // The review's scenario: no contact → no auto-pause → triage must not pause.
      const quiet = await mk(false);
      expect(quiet.autoPaused).toBe(false);
      await quality.adminUpdateIncident("adminA", quiet.id, "UNDER_REVIEW");
      expect(await paused()).toBe(false);
      await quality.adminUpdateIncident("adminA", quiet.id, "UNSUBSTANTIATED");
      expect(await paused()).toBe(false);

      // A justified report pauses, stays paused through triage, and lifts when cleared.
      const real = await mk(true);
      expect(await paused()).toBe(true);
      await quality.adminUpdateIncident("adminA", real.id, "UNDER_REVIEW");
      expect(await paused()).toBe(true);
      // Resolving an unrelated, non-pausing report doesn't lift it while the real one is open.
      const other = await mk(false);
      await quality.adminUpdateIncident("adminA", other.id, "UNSUBSTANTIATED");
      expect(await paused()).toBe(true);
      await quality.adminUpdateIncident("adminA", real.id, "UNSUBSTANTIATED");
      expect(await paused()).toBe(false);
    });
  });

  describe("review2 #9: graduate credit", () => {
    it("is granted once even when two grants race, and a failed attempt can be retried", async () => {
      const { withRls, SYSTEM } = M.rls;
      const grad = await M.prisma.user.create({ data: { email: `${crypto.randomUUID()}@test.local`, passwordHash: "x", name: "Grad", role: "MENTOR", journeyCompletedAt: new Date(), stripeCustomerId: id(`cus_grad_${crypto.randomUUID()}`) } });
      const credits = () => withRls(SYSTEM, (tx: any) => tx.accountCredit.count({ where: { userId: grad.id, source: "GRADUATE_CREDIT" } }));

      // The review's scenario: a double-click (or retry) runs two grants at once.
      stripe.customers.createBalanceTransaction.mockClear();
      const results = await Promise.all([M.billing.maybeGrantGraduateCredit(grad.id), M.billing.maybeGrantGraduateCredit(grad.id)]);
      expect(results.filter((r: number | null) => r !== null)).toHaveLength(1);
      expect(await credits()).toBe(1);
      expect(stripe.customers.createBalanceTransaction).toHaveBeenCalledTimes(1);
      expect(await M.billing.maybeGrantGraduateCredit(grad.id)).toBeNull();

      // A Stripe failure leaves a PENDING credit that a later attempt finishes.
      const grad2 = await M.prisma.user.create({ data: { email: `${crypto.randomUUID()}@test.local`, passwordHash: "x", name: "Grad2", role: "MENTOR", journeyCompletedAt: new Date(), stripeCustomerId: id(`cus_grad2_${crypto.randomUUID()}`) } });
      stripe.customers.createBalanceTransaction.mockRejectedValueOnce(new Error("stripe down"));
      await expect(M.billing.maybeGrantGraduateCredit(grad2.id)).rejects.toThrow("stripe down");
      const pending = await withRls(SYSTEM, (tx: any) => tx.accountCredit.findFirst({ where: { userId: grad2.id } }));
      expect(pending.status).toBe("PENDING");
      // An immediate second call must not apply it concurrently…
      expect(await M.billing.maybeGrantGraduateCredit(grad2.id)).toBeNull();
      // …the nightly job finishes it once it can't still be in flight.
      await M.billing.reconcilePendingCredits(new Date(Date.now() + 15 * 60_000));
      expect((await withRls(SYSTEM, (tx: any) => tx.accountCredit.findUnique({ where: { id: pending.id } }))).status).toBe("GRANTED");
    });
  });

  describe("review3 #3: graduate credit survives crashes", () => {
    const grad = async () =>
      M.prisma.user.create({ data: { email: `${crypto.randomUUID()}@test.local`, passwordHash: "x", name: "Grad", role: "MENTOR", journeyCompletedAt: new Date(), stripeCustomerId: id(`cus_${crypto.randomUUID()}`) } });

    it("a crash right after the claim leaves a pending credit that the nightly job completes", async () => {
      const { withRls, SYSTEM } = M.rls;
      const u = await grad();
      // Simulate the process dying after the claim committed (Stripe never called).
      stripe.customers.createBalanceTransaction.mockRejectedValueOnce(new Error("process killed"));
      await expect(M.billing.maybeGrantGraduateCredit(u.id)).rejects.toThrow();
      const row = await withRls(SYSTEM, (tx: any) => tx.accountCredit.findFirst({ where: { userId: u.id } }));
      expect((await M.prisma.user.findUnique({ where: { id: u.id } })).graduateCreditGrantedAt).not.toBeNull();
      expect(row.status).toBe("PENDING");

      const later = new Date(Date.now() + 15 * 60_000);
      const result = await M.billing.reconcilePendingCredits(later);
      expect(result.completed).toBeGreaterThanOrEqual(1);
      expect((await withRls(SYSTEM, (tx: any) => tx.accountCredit.findUnique({ where: { id: row.id } }))).status).toBe("GRANTED");
    });

    it("if Stripe already applied the credit, finishing it reuses that credit instead of crediting twice", async () => {
      const { withRls, SYSTEM } = M.rls;
      const u = await grad();
      stripe.customers.createBalanceTransaction.mockRejectedValueOnce(new Error("response lost"));
      await expect(M.billing.maybeGrantGraduateCredit(u.id)).rejects.toThrow();
      const row = await withRls(SYSTEM, (tx: any) => tx.accountCredit.findFirst({ where: { userId: u.id } }));
      // Stripe had actually applied it (tagged with our credit id) before the response was lost.
      balanceTxns[u.stripeCustomerId] = [{ id: id("cbtxn_already_applied"), metadata: { accountCreditId: row.id } }];
      stripe.customers.createBalanceTransaction.mockClear();

      await M.billing.reconcilePendingCredits(new Date(Date.now() + 15 * 60_000)); // e.g. days later: Stripe's key has expired
      const done = await withRls(SYSTEM, (tx: any) => tx.accountCredit.findUnique({ where: { id: row.id } }));
      expect(done).toMatchObject({ status: "GRANTED", stripeBalanceTxnId: id("cbtxn_already_applied") });
      expect(stripe.customers.createBalanceTransaction).not.toHaveBeenCalled();
    });
  });

  describe("review3 #6: reopening a resolved incident", () => {
    it("re-pauses for a report that justified a pause, and not for one that didn't", async () => {
      const { withRls, SYSTEM } = M.rls;
      const quality = await import("../../backend/src/services/credentialing/quality.service");
      const mentor = await user("MENTOR");
      const paused = async () => (await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.findUnique({ where: { userId: mentor.id } })))?.matchingPaused ?? false;
      const mk = async (contacted: boolean) => {
        const mentee = await user("SEEKER");
        const m = await M.prisma.match.create({ data: { seekerId: mentee.id, mentorId: mentor.id, status: "ACTIVE", conversation: { create: {} } }, include: { conversation: true } });
        if (contacted) await M.prisma.message.create({ data: { conversationId: m.conversation.id, senderId: mentor.id, content: "hi" } });
        return quality.reportIncident(mentee.id, { mentorId: mentor.id, matchId: m.id, category: "other", description: "something to look at" });
      };

      const x = await mk(true);
      await quality.adminUpdateIncident("adminA", x.id, "UNSUBSTANTIATED");
      expect(await paused()).toBe(false);
      // New evidence: reopen it. The mentor must be paused again while it's open.
      await quality.adminUpdateIncident("adminA", x.id, "UNDER_REVIEW");
      expect(await paused()).toBe(true);
      await quality.adminUpdateIncident("adminA", x.id, "UNSUBSTANTIATED");
      expect(await paused()).toBe(false);

      // Reopening a report that never justified a pause doesn't pause.
      const quiet = await mk(false);
      await quality.adminUpdateIncident("adminA", quiet.id, "UNSUBSTANTIATED");
      await quality.adminUpdateIncident("adminA", quiet.id, "UNDER_REVIEW");
      expect(await paused()).toBe(false);
    });
  });

  describe("review3 #7: background results that will never match", () => {
    it("are recorded as ignored instead of failing forever when no invite is in flight", async () => {
      const { withRls, SYSTEM } = M.rls;
      // No CONSENT_PENDING invite in flight (finish any left by other tests).
      await withRls(SYSTEM, (tx: any) => tx.backgroundCheck.updateMany({ where: { status: "CONSENT_PENDING", vendorCandidateId: null }, data: { status: "CANCELED" } }));
      const evt = { eventId: id("e_stray"), reportId: id("rpt_other_env"), candidateId: id("cand_other_env"), result: "CLEAR" as const };
      expect(await M.cred.applyBackgroundResult(evt)).toBe("ignored");
      expect(await M.cred.applyBackgroundResult(evt)).toBe("duplicate"); // redelivery: 200, not another failure
      const audit = await M.prisma.auditLog.findFirst({ where: { action: "CREDENTIAL_BG_UNMATCHED_EVENT", metadata: { path: ["vendorReportId"], equals: evt.reportId } } });
      expect(audit).not.toBeNull();
    });
  });

  describe("review3 #8: a refunded retention bonus can be earned again", () => {
    it("whether it was reversed before payment or clawed back after", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const p = await price("c599ret", "COMPANION", 599);
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } }));
      const setupPair = async (priorBonus: "reversed" | "clawedBack") => {
        const seeker = await user("SEEKER");
        await withRls(SYSTEM, async (tx: any) => {
          const sub = await tx.subscription.create({ data: { userId: seeker.id, planId: p.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date("2026-05-01T00:00:00Z"), currentPeriodEnd: new Date("2026-06-01T00:00:00Z") } });
          await tx.subscriptionPayment.create({ data: { subscriptionId: sub.id, userId: seeker.id, stripeChargeId: id(`ch_ret_${seeker.id}`), amountCents: 599, periodStart: new Date("2026-05-01T00:00:00Z"), periodEnd: new Date("2026-06-01T00:00:00Z") } });
          for (const m of ["2026-03", "2026-04"]) {
            await tx.earningEvent.create({ data: { mentorId: mentor.id, menteeId: seeker.id, type: "COMPANION_ACTIVE", amountCents: 250, status: "AVAILABLE", periodMonth: m, idempotencyKey: `active:${mentor.id}:${seeker.id}:${m}`, availableAt: new Date() } });
          }
          // An earlier retention bonus for this pair that was refunded.
          const old = await tx.earningEvent.create({
            data: { mentorId: mentor.id, menteeId: seeker.id, type: "RETENTION_BONUS", amountCents: 500, status: priorBonus === "reversed" ? "REVERSED" : "PAID", periodMonth: "2026-02", idempotencyKey: `retention:${mentor.id}:${seeker.id}`, availableAt: new Date() },
          });
          if (priorBonus === "clawedBack") {
            await tx.earningEvent.create({ data: { mentorId: mentor.id, type: "CLAWBACK", amountCents: -500, status: "AVAILABLE", periodMonth: "2026-02", reversesEventId: old.id, idempotencyKey: id(`claw_${old.id}`), availableAt: new Date() } });
          }
        });
        const match = await M.prisma.match.create({ data: { seekerId: seeker.id, mentorId: mentor.id, status: "ACTIVE", activatedAt: new Date("2026-03-01T00:00:00Z"), createdAt: new Date("2026-03-01T00:00:00Z"), conversation: { create: {} } }, include: { conversation: true } });
        for (const day of [2, 9, 16]) {
          await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: seeker.id, content: "hi", createdAt: new Date(Date.UTC(2026, 4, day, 9)) } });
          await M.prisma.message.create({ data: { conversationId: match.conversation.id, senderId: mentor.id, content: "here", createdAt: new Date(Date.UTC(2026, 4, day, 10)) } });
        }
        return seeker;
      };
      const a = await setupPair("reversed");
      const b = await setupPair("clawedBack");

      await M.earnings.finalizeMonth("2026-05", new Date("2026-06-03T00:00:00Z"));
      for (const s of [a, b]) {
        const fresh = await withRls(SYSTEM, (tx: any) => tx.earningEvent.findFirst({ where: { mentorId: mentor.id, menteeId: s.id, type: "RETENTION_BONUS", periodMonth: "2026-05" } }));
        expect(fresh).toMatchObject({ amountCents: 500, idempotencyKey: `retention:${mentor.id}:${s.id}:2026-05` });
      }
      // Idempotent: closing the month again doesn't pay a second bonus.
      await M.earnings.finalizeMonth("2026-05", new Date("2026-06-04T00:00:00Z"));
      expect(await withRls(SYSTEM, (tx: any) => tx.earningEvent.count({ where: { mentorId: mentor.id, type: "RETENTION_BONUS", periodMonth: "2026-05" } }))).toBe(2);
    });
  });

  // ── Credential expiry ───────────────────────────────────────────────────────

  describe("Copilot review: activating matches", () => {
    it("two activations racing for a mentor's last seat: exactly one wins", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { updateMatchStatus } = await import("../../backend/src/controllers/match.controller");
      const { DEFAULT_MONETIZATION_CONFIG } = await import("../../backend/src/config/monetization");
      const cap = DEFAULT_MONETIZATION_CONFIG.payouts.caps.companionMentees;
      const mentor = await user("MENTOR");
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } }));
      for (let i = 0; i < cap - 1; i++) {
        const s = await user("SEEKER");
        await M.prisma.match.create({ data: { seekerId: s.id, mentorId: mentor.id, status: "ACTIVE", activatedAt: new Date() } });
      }
      const pending = [];
      for (let i = 0; i < 2; i++) {
        const s = await user("SEEKER"); // new accounts are in their free trial
        pending.push(await M.prisma.match.create({ data: { seekerId: s.id, mentorId: mentor.id, status: "PENDING" } }));
      }
      const activate = async (m: any) => {
        const out: any = { status: 200 };
        const res: any = { status: (c: number) => ((out.status = c), res), json: (b: any) => (out.body = b) };
        await updateMatchStatus({ params: { id: m.id }, body: { status: "ACTIVE" }, auth: { sub: mentor.id, role: "MENTOR", jti: "j" } } as any, res);
        return out;
      };
      const results = await Promise.all(pending.map(activate));
      expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
      expect(results.find((r) => r.status === 403).body.code).toBe("AT_CAPACITY");
      expect(await M.prisma.match.count({ where: { mentorId: mentor.id, status: "ACTIVE" } })).toBe(cap);
    });

    // Doesn't rely on timing: another activation holds the lock and takes the last seat.
    it("waits for an activation already in progress, then sees the seat is gone", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { updateMatchStatus } = await import("../../backend/src/controllers/match.controller");
      const { DEFAULT_MONETIZATION_CONFIG } = await import("../../backend/src/config/monetization");
      const cap = DEFAULT_MONETIZATION_CONFIG.payouts.caps.companionMentees;
      const mentor = await user("MENTOR");
      await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 2 } }));
      for (let i = 0; i < cap - 1; i++) {
        const s = await user("SEEKER");
        await M.prisma.match.create({ data: { seekerId: s.id, mentorId: mentor.id, status: "ACTIVE", activatedAt: new Date() } });
      }
      const [first, second] = [await user("SEEKER"), await user("SEEKER")];
      const waiting = await M.prisma.match.create({ data: { seekerId: second.id, mentorId: mentor.id, status: "PENDING" } });

      let locked!: () => void;
      let release!: () => void;
      const isLocked = new Promise<void>((r) => (locked = r));
      const released = new Promise<void>((r) => (release = r));
      const inProgress = withRls(SYSTEM, async (tx: any) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`match-capacity:${mentor.id}`}))`;
        locked();
        await released;
        await tx.match.create({ data: { seekerId: first.id, mentorId: mentor.id, status: "ACTIVE", activatedAt: new Date() } });
      });
      await isLocked;

      const out: any = { status: 200 };
      const res: any = { status: (c: number) => ((out.status = c), res), json: (b: any) => (out.body = b) };
      let finishedEarly = false;
      let done = false;
      const activation = updateMatchStatus({ params: { id: waiting.id }, body: { status: "ACTIVE" }, auth: { sub: mentor.id, role: "MENTOR", jti: "j" } } as any, res).then(() => {
        done = true;
      });
      await Promise.race([activation, new Promise((r) => setTimeout(r, 3000))]);
      finishedEarly = done;
      release(); // always, so a failure can't leave the lock held
      await Promise.all([inProgress, activation]);

      expect(finishedEarly).toBe(false);
      expect(out.status).toBe(403);
      expect(out.body.code).toBe("AT_CAPACITY");
      expect(await M.prisma.match.count({ where: { mentorId: mentor.id, status: "ACTIVE" } })).toBe(cap);
    });
  });

  describe("Copilot review: recertification uses current training", () => {
    it("a recent pass of an outdated module version doesn't renew the mentor", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const mod = await withRls(SYSTEM, (tx: any) =>
        tx.trainingModule.create({ data: { key: id("core-v2"), title: "Core", tier: "CORE", lessons: [], quiz: [], version: 2 } })
      );
      try {
        await withRls(SYSTEM, async (tx: any) => {
          await tx.mentorCredentialProfile.create({ data: { userId: mentor.id, level: 1, recertDueAt: new Date(Date.now() - 86_400_000) } });
          await tx.backgroundCheck.create({ data: { userId: mentor.id, provider: "mock", status: "CLEAR", isRecheck: true } });
          const core = await tx.trainingModule.findMany({ where: { tier: "CORE", active: true } });
          for (const m of core) {
            await tx.trainingCompletion.create({
              data: { userId: mentor.id, moduleId: m.id, moduleVersion: m.id === mod.id ? 1 : m.version, scorePercent: 100, passed: true },
            });
          }
        });
        const paused = async () => (await withRls(SYSTEM, (tx: any) => tx.mentorCredentialProfile.findUnique({ where: { userId: mentor.id } }))).recertPaused;

        await M.credJobs.recertificationJob();
        expect(await paused()).toBe(true);

        await withRls(SYSTEM, (tx: any) =>
          tx.trainingCompletion.update({ where: { userId_moduleId: { userId: mentor.id, moduleId: mod.id } }, data: { moduleVersion: 2 } })
        );
        await M.credJobs.recertificationJob();
        expect(await paused()).toBe(false);
      } finally {
        await withRls(SYSTEM, (tx: any) => tx.trainingModule.update({ where: { id: mod.id }, data: { active: false } }));
      }
    });
  });

  describe("Copilot review: failed emails are retried", () => {
    it("a session reminder retries only the person whose email failed", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { JOBS } = await import("../../backend/src/jobs/run");
      const mentor = await user("MENTOR");
      const mentee = await user("SEEKER");
      const gp = await price("g1999remind", "GUIDE", 1999);
      const session = await withRls(SYSTEM, async (tx: any) => {
        const sub = await tx.subscription.create({ data: { userId: mentee.id, planId: gp.planId, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 2e9) } });
        return tx.liveSession.create({ data: { menteeId: mentee.id, mentorId: mentor.id, subscriptionId: sub.id, startsAt: new Date(Date.now() + 10 * 3_600_000), mode: "VIDEO" } });
      });
      const row = () => withRls(SYSTEM, (tx: any) => tx.liveSession.findUnique({ where: { id: session.id } }));
      const mine = (emails: { to: string }[]) => emails.map((e) => e.to).filter((to) => to === mentor.email || to === mentee.email);

      const first = await withEmail((to) => to !== mentee.email, () => JOBS.hourly(new Date()));
      expect(mine(first)).toEqual([mentor.email]);
      expect((await row()).reminder24hSentAt).toBeNull();

      const second = await withEmail(() => true, () => JOBS.hourly(new Date()));
      expect(mine(second)).toEqual([mentee.email]);
      expect((await row()).reminder24hSentAt).not.toBeNull();

      expect(mine(await withEmail(() => true, () => JOBS.hourly(new Date())))).toEqual([]);
    });

    it("the Journey Pass prompt is only marked sent once it's accepted", async () => {
      const { withRls, SYSTEM } = M.rls;
      const { JOBS } = await import("../../backend/src/jobs/run");
      const seeker = await user("SEEKER");
      const sub = await withRls(SYSTEM, async (tx: any) => {
        const plan = await tx.plan.findUniqueOrThrow({ where: { code: "JOURNEY_PASS" } });
        return tx.subscription.create({
          data: { userId: seeker.id, planId: plan.id, status: "ACTIVE", source: "JOURNEY_PASS", currentPeriodStart: new Date(Date.now() - 81 * 86_400_000), currentPeriodEnd: new Date(Date.now() + 9 * 86_400_000) },
        });
      });
      const markedAt = async () => (await withRls(SYSTEM, (tx: any) => tx.subscription.findUnique({ where: { id: sub.id } }))).renewalPromptSentAt;

      await withEmail(() => false, () => JOBS.nightly(new Date()));
      expect(await markedAt()).toBeNull();

      const mine = (await withEmail(() => true, () => JOBS.nightly(new Date()))).filter((e) => e.to === seeker.email);
      expect(mine).toHaveLength(1);
      expect(await markedAt()).not.toBeNull();
    });

    it("a credential-expiry warning is only marked sent once it's accepted", async () => {
      const { withRls, SYSTEM } = M.rls;
      const mentor = await user("MENTOR");
      const cred = await withRls(SYSTEM, (tx: any) =>
        tx.externalCredential.create({
          data: { userId: mentor.id, credentialType: "LPC", issuingBody: "Board", credentialNumberEnc: "v1:a:b:c", expiresAt: new Date(Date.now() + 4.5 * 86_400_000), status: "VERIFIED" },
        })
      );
      const marked = async () => (await withRls(SYSTEM, (tx: any) => tx.externalCredential.findUnique({ where: { id: cred.id } }))).remindersSent;

      await withEmail(() => false, () => M.credJobs.credentialExpiryJob());
      expect(await marked()).toEqual([]);

      const mine = (await withEmail(() => true, () => M.credJobs.credentialExpiryJob())).filter((e) => e.to === mentor.email);
      expect(mine).toEqual([{ to: mentor.email, subject: "Your credential expires in 5 days" }]);
      expect([...(await marked())].sort((a, b) => a - b)).toEqual([7, 30, 60]);

      const again = await withEmail(() => true, () => M.credJobs.credentialExpiryJob());
      expect(again.filter((e) => e.to === mentor.email)).toEqual([]);
    });
  });

  describe("Copilot review: admin gift prices", () => {
    it("need a supported length, and can only replace a gift of the same length", async () => {
      const { withRls, SYSTEM } = M.rls;
      const admin = await import("../../backend/src/services/admin/catalog-admin.service");
      const create = vi.fn(async () => ({ id: `price_${crypto.randomUUID()}` }));
      (stripe as any).prices = { create };
      const gift = (over: object) => admin.createPrice("adminA", { plan: "COMPANION", kind: "GIFT", amountCents: 1500, interval: "ONE_TIME", label: "gift", ...over } as any);

      await expect(gift({})).rejects.toThrow(/gift length/);
      await expect(gift({ months: 2 })).rejects.toThrow(/gift length/);
      await expect(gift({ months: 3, plan: "GUIDE" })).rejects.toThrow(/Companion/);
      expect(create).not.toHaveBeenCalled(); // nothing left behind in Stripe

      const old = await gift({ months: 3 });
      expect(old.months).toBe(3);
      await expect(gift({ months: 1, replacesLookupKey: old.lookupKey })).rejects.toThrow(/same length/);
      await expect(gift({ months: 3, replacesLookupKey: "missing" })).rejects.toThrow(/wasn't found/);
      expect(create).toHaveBeenCalledTimes(1);

      const replacement = await gift({ months: 3, replacesLookupKey: old.lookupKey });
      const rows = await withRls(SYSTEM, (tx: any) => tx.priceOption.findMany({ where: { id: { in: [old.id, replacement.id] } } }));
      expect(rows.find((r: any) => r.id === old.id).active).toBe(false);
      expect(rows.find((r: any) => r.id === replacement.id)).toMatchObject({ active: true, months: 3 });
    });
  });

  describe("credential expiry", () => {
    it("downgrades a Credentialed Guide to Level 2 and hands Guide mentees off gracefully", async () => {
      const { withRls, SYSTEM } = M.rls;
      const guide = await user("MENTOR");
      const mentee = await user("SEEKER");
      const guidePrice = await price("g1999", "GUIDE", 1999);
      const sub = await withRls(SYSTEM, async (tx: any) => {
        await tx.mentorCredentialProfile.create({ data: { userId: guide.id, level: 3 } });
        await tx.externalCredential.create({ data: { userId: guide.id, credentialType: "LPC", issuingBody: "Board", credentialNumberEnc: "v1:a:b:c", expiresAt: new Date(Date.now() - 3600_000), status: "VERIFIED" } });
        return tx.subscription.create({ data: { userId: mentee.id, planId: guidePrice.planId, priceOptionId: guidePrice.id, status: "ACTIVE", source: "STRIPE", currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 2e9), liveSessionsUsed: 1 } });
      });
      const match = await M.prisma.match.create({ data: { seekerId: mentee.id, mentorId: guide.id, status: "ACTIVE", activatedAt: new Date() } });
      const session = await withRls(SYSTEM, (tx: any) => tx.liveSession.create({ data: { menteeId: mentee.id, mentorId: guide.id, subscriptionId: sub.id, startsAt: new Date(Date.now() + 3 * 86_400_000), mode: "VIDEO" } }));

      await M.credJobs.credentialExpiryJob();

      const after = await withRls(SYSTEM, async (tx: any) => ({
        profile: await tx.mentorCredentialProfile.findUnique({ where: { userId: guide.id } }),
        session: await tx.liveSession.findUnique({ where: { id: session.id } }),
        sub: await tx.subscription.findUnique({ where: { id: sub.id } }),
      }));
      expect(after.profile.level).toBe(2);
      expect(after.session.status).toBe("CANCELED");
      expect(after.sub.liveSessionsUsed).toBe(0); // allowance refunded
      expect((await M.prisma.match.findUnique({ where: { id: match.id } })).status).toBe("PAUSED");
    });
  });
});
