/**
 * Job runner. Each job is idempotent, so a retry or double-run is harmless.
 * Scheduled by systemd timers (backend/deploy/systemd/*.timer):
 *
 *   node dist/jobs/run.js nightly   # every night 03:15 UTC
 *   node dist/jobs/run.js hourly    # reminders + auto-confirm
 *   node dist/jobs/run.js payouts   # daily; acts only on the payout day
 *
 * A Postgres advisory lock prevents two copies of the same job overlapping.
 */

import path from "path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env"), override: false });

import { prisma } from "../lib/prisma";
import { getMonetizationConfig, isFeatureEnabled } from "../lib/platform-settings";
import { withRls, SYSTEM } from "../lib/rls";
import { writeAuditLogTx } from "../lib/audit";
import { FRONTEND_URL } from "../lib/stripe";
import { monthKey, reconcilePendingCredits } from "../services/billing/billing.service";
import { autoConfirmDueSessions } from "../services/billing/live-sessions.service";
import { sendNotificationEmail } from "../services/email.service";
import { credentialExpiryJob, mentoringMinutesJob, recertificationJob } from "../services/credentialing/jobs";
import { sampleMonthlyAudits } from "../services/credentialing/quality.service";
import { finalizeMonth, payoutsEnabled, previousMonth, releasePendingJob, sessionEarningsJob } from "../services/payouts/earnings.service";
import { createBatch } from "../services/payouts/payouts.service";

/** Finalize the previous month only once late confirmations have settled. */
const FINALIZE_AFTER_DAY = 3;

/**
 * Lease-style lock in PlatformSetting. Session advisory locks are unsafe behind
 * Neon's PgBouncer (transaction pooling): the unlock can land on a different
 * connection. A lease row, claimed under a transaction-scoped lock, is safe and
 * self-expires if a run crashes.
 */
async function withJobLock<T>(name: string, fn: () => Promise<T>, leaseMinutes = 120): Promise<T | "locked"> {
  const key = `job-lock:${name}`;
  const claimed = await withRls(SYSTEM, async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
    const row = await tx.platformSetting.findUnique({ where: { key } });
    const until = row ? Date.parse(String((row.value as any)?.until)) : 0;
    if (until > Date.now()) return false;
    const value = { until: new Date(Date.now() + leaseMinutes * 60_000).toISOString() };
    await tx.platformSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
    return true;
  });
  if (!claimed) return "locked";
  try {
    return await fn();
  } finally {
    await withRls(SYSTEM, (tx) => tx.platformSetting.delete({ where: { key } })).catch(() => undefined);
  }
}

async function journeyPassPrompts(now: Date) {
  const config = await getMonetizationConfig();
  const promptMs = config.pricing.journeyPassPromptDay * 86_400_000;
  const subs = await withRls(SYSTEM, (tx) =>
    tx.subscription.findMany({ where: { source: "JOURNEY_PASS", status: "ACTIVE", renewalPromptSentAt: null, currentPeriodEnd: { gt: now } } })
  );
  let sent = 0;
  for (const s of subs) {
    if (now.getTime() - s.currentPeriodStart.getTime() < promptMs) continue;
    const user = await prisma.user.findUnique({ where: { id: s.userId }, select: { email: true } });
    if (user) {
      const sentOk = await sendNotificationEmail(user.email, "Your Journey Pass ends soon", [
        `Your 90-day Journey Pass ends on ${s.currentPeriodEnd.toDateString()}. It won't renew automatically.`,
        "If you'd like to keep talking with your mentor, you can continue on Companion at the price that fits you.",
      ], { label: "Keep going", url: `${FRONTEND_URL}/pricing` });
      if (!sentOk) continue; // not marked as sent, so the next run tries again
    }
    await withRls(SYSTEM, (tx) => tx.subscription.update({ where: { id: s.id }, data: { renewalPromptSentAt: now } }));
    sent++;
  }
  return sent;
}

/** Non-Stripe seats (gift, sponsor, scholarship, pass) simply end. */
async function expireOneTimeSeats(now: Date) {
  return withRls(SYSTEM, async (tx) => {
    const res = await tx.subscription.updateMany({
      where: { source: { not: "STRIPE" }, status: "ACTIVE", currentPeriodEnd: { lte: now } },
      data: { status: "EXPIRED", endedAt: now },
    });
    if (res.count) await writeAuditLogTx(tx, { action: "BILLING_SEATS_EXPIRED", resource: "Subscription", metadata: { count: res.count } });
    return res.count;
  });
}

async function sessionReminders(now: Date) {
  const sessions = await withRls(SYSTEM, (tx) =>
    tx.liveSession.findMany({ where: { status: "BOOKED", startsAt: { gt: now, lte: new Date(now.getTime() + 25 * 3_600_000) } } })
  );
  let sent = 0;
  for (const s of sessions) {
    const hours = (s.startsAt.getTime() - now.getTime()) / 3_600_000;
    const field = hours <= 1.5 ? "reminder1hSentAt" : hours <= 25 ? "reminder24hSentAt" : null;
    if (!field || s[field]) continue;
    const sentToField = field === "reminder1hSentAt" ? "reminder1hSentTo" : "reminder24hSentTo";
    const users = await prisma.user.findMany({ where: { id: { in: [s.menteeId, s.mentorId] } }, select: { id: true, email: true } });
    let failed = false;
    for (const u of users) {
      if (s[sentToField].includes(u.id)) continue; // emailed by an earlier run
      // "Coming up", not "tomorrow": a retry can go out on the day itself.
      const sentOk = await sendNotificationEmail(u.email, `Reminder: live session ${field === "reminder1hSentAt" ? "in about an hour" : "coming up"}`, [
        `Your ${s.mode.toLowerCase()} session starts at ${s.startsAt.toUTCString()}.`,
        "MyAlongside mentors offer peer support from lived experience. This is not a substitute for professional care. In crisis, call or text 988 or call 911.",
      ], { label: "Open your session", url: `${FRONTEND_URL}/sessions` });
      if (!sentOk) {
        failed = true;
        continue;
      }
      await withRls(SYSTEM, (tx) => tx.liveSession.update({ where: { id: s.id }, data: { [sentToField]: { push: u.id } } }));
    }
    if (failed) continue; // the next run retries only whoever wasn't emailed
    await withRls(SYSTEM, (tx) => tx.liveSession.update({ where: { id: s.id }, data: { [field]: now } }));
    sent++;
  }
  return sent;
}

const JOBS: Record<string, (now: Date) => Promise<unknown>> = {
  async hourly(now) {
    if (!(await isFeatureEnabled("pricing_v2"))) return { skipped: "pricing_v2 off" };
    return { autoConfirmed: await autoConfirmDueSessions(now), reminders: await sessionReminders(now) };
  },

  async nightly(now) {
    const out: Record<string, unknown> = {};
    if (await isFeatureEnabled("pricing_v2")) {
      out.expiredSeats = await expireOneTimeSeats(now);
      out.journeyPassPrompts = await journeyPassPrompts(now);
      out.pendingCredits = await reconcilePendingCredits(now);
    }
    if (await isFeatureEnabled("credentialing_v2")) {
      out.credentials = await credentialExpiryJob(now);
      out.recert = await recertificationJob(now);
      out.mentoringMinutes = await mentoringMinutesJob();
      if (now.getUTCDate() === 1) out.audits = await sampleMonthlyAudits(now);
    }
    if (await payoutsEnabled()) {
      out.sessionEarnings = await sessionEarningsJob(now);
      if (now.getUTCDate() >= FINALIZE_AFTER_DAY) out.finalized = await finalizeMonth(previousMonth(monthKey(now)), now);
      out.released = await releasePendingJob(now);
    }
    return out;
  },

  /** On the payout day: build the batch preview for admins to approve and execute. */
  async payouts(now) {
    if (!(await payoutsEnabled())) return { skipped: "flags off" };
    const config = await getMonetizationConfig();
    if (now.getUTCDate() !== config.payouts.payoutDayOfMonth) return { skipped: "not payout day" };
    await releasePendingJob(now);
    const { batch, planned } = await createBatch(previousMonth(monthKey(now)), null);
    return { batchId: batch.id, payouts: planned.filter((p) => p.status === "PAY").length };
  },
};

async function main() {
  const name = process.argv[2];
  const job = name ? JOBS[name] : undefined;
  if (!job) {
    console.error(`Usage: run.ts <${Object.keys(JOBS).join("|")}>`);
    process.exitCode = 2;
    return;
  }
  const started = Date.now();
  const result = await withJobLock(name, () => job(new Date()));
  console.log(JSON.stringify({ job: name, ms: Date.now() - started, result }));
}

if (require.main === module) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}

export { JOBS };
