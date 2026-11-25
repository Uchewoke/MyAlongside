/**
 * Review 2 #3: reading settings inside an open transaction must not need a
 * second pool connection, and must never silently fall back to defaults.
 *
 * Runs with a ONE-connection pool so any nested transaction is starved —
 * exactly what happens under load in production.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.MONETIZATION_TEST_DATABASE_URL;
if (URL_) {
  const host = new URL(URL_).hostname;
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error("Refusing to run DB tests against a non-local host");
  process.env.DATABASE_URL = `${URL_}${URL_.includes("?") ? "&" : "?"}connection_limit=1&pool_timeout=3`;
}

let M: any;

describe.skipIf(!URL_)("settings inside transactions (1-connection pool)", () => {
  beforeAll(async () => {
    M = {
      prisma: (await import("../../backend/src/lib/prisma")).prisma,
      rls: await import("../../backend/src/lib/rls"),
      settings: await import("../../backend/src/lib/platform-settings"),
    };
    await M.rls.withRls(M.rls.SYSTEM, async (tx: any) => {
      await tx.platformSetting.upsert({
        where: { key: "monetization" },
        create: { key: "monetization", value: { payouts: { targetPayoutPercentOfNetRevenue: 42 } } },
        update: { value: { payouts: { targetPayoutPercentOfNetRevenue: 42 } } },
      });
      // Self-contained: don't depend on another test file having set this.
      await tx.platformSetting.upsert({ where: { key: "flag:pricing_v2" }, create: { key: "flag:pricing_v2", value: true }, update: { value: true } });
    });
  });

  afterAll(async () => {
    await M?.rls.withRls(M.rls.SYSTEM, (tx: any) => tx.platformSetting.deleteMany({ where: { key: "monetization" } }));
    await M?.prisma.$disconnect();
  });

  it("returns the admin's settings from inside a SYSTEM transaction without a second connection", async () => {
    M.settings.invalidateSettingsCache();
    const cfg = await M.rls.withRls(M.rls.SYSTEM, () => M.settings.getMonetizationConfig());
    expect(cfg.payouts.targetPayoutPercentOfNetRevenue).toBe(42);
  }, 30_000);

  it("also works from inside a user-context transaction (settings are readable there)", async () => {
    M.settings.invalidateSettingsCache();
    const cfg = await M.rls.withRls({ role: "MENTOR", userId: "someone" }, () => M.settings.getMonetizationConfig());
    expect(cfg.payouts.targetPayoutPercentOfNetRevenue).toBe(42);
    expect(await M.rls.withRls({ role: "SEEKER", userId: "u" }, () => M.settings.isFeatureEnabled("pricing_v2"))).toBe(true);
  }, 30_000);

  it("a failed settings read doesn't poison the caller's transaction (review 3 #4)", async () => {
    M.settings.invalidateSettingsCache();
    // Make the read fail for real inside the transaction (missing table → P2021),
    // then prove the SAME transaction still works afterwards. The final throw
    // rolls everything back, including the rename.
    await expect(
      M.rls.withRls(M.rls.SYSTEM, async (tx: any) => {
        await tx.$executeRawUnsafe(`ALTER TABLE "PlatformSetting" RENAME TO "PlatformSetting_hidden"`);
        const cfg = await M.settings.getMonetizationConfig(); // read fails; handled
        expect(cfg.payouts.targetPayoutPercentOfNetRevenue).toBe(50); // table "missing" → defaults (the only allowed fallback)
        expect(await tx.plan.count()).toBeGreaterThanOrEqual(0); // would be 25P02 "transaction is aborted" without the savepoint
        throw new Error("undo");
      })
    ).rejects.toThrow("undo");
    // The rename was rolled back; real settings are back.
    expect((await M.settings.getMonetizationConfig()).payouts.targetPayoutPercentOfNetRevenue).toBe(42);
  }, 30_000);

  it("fire-and-forget work that outlives a transaction doesn't try to reuse it (review 3 #5)", async () => {
    let later!: Promise<number>;
    await M.rls.withRls(M.rls.SYSTEM, async () => {
      // Started inside the transaction, not awaited; runs after it commits.
      later = new Promise((r) => setTimeout(r, 200)).then(async () => {
        M.settings.invalidateSettingsCache();
        expect(M.rls.currentRlsTx()).toBeUndefined();
        return (await M.settings.getMonetizationConfig()).payouts.targetPayoutPercentOfNetRevenue;
      });
    });
    await expect(later).resolves.toBe(42); // old code: "Transaction already closed"
  }, 30_000);

  it("never caches values read inside a transaction (it might roll back)", async () => {
    M.settings.invalidateSettingsCache();
    await expect(
      M.rls.withRls(M.rls.SYSTEM, async (tx: any) => {
        await tx.platformSetting.update({ where: { key: "monetization" }, data: { value: { payouts: { targetPayoutPercentOfNetRevenue: 7 } } } });
        expect((await M.settings.getMonetizationConfig()).payouts.targetPayoutPercentOfNetRevenue).toBe(7);
        throw new Error("rollback");
      })
    ).rejects.toThrow("rollback");
    expect((await M.settings.getMonetizationConfig()).payouts.targetPayoutPercentOfNetRevenue).toBe(42);
  }, 30_000);
});
