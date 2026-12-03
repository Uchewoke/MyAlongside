/**
 * Nightly credentialing jobs. All idempotent.
 */

import { prisma } from "../../lib/prisma";
import { withRls, SYSTEM } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig } from "../../lib/platform-settings";
import { FRONTEND_URL } from "../../lib/stripe";
import { sendNotificationEmail } from "../email.service";
import { downgradeFromGuide, notifyGuideMenteesOfReassignment } from "./credentialing.service";
import { estimateMentoringMinutes } from "./ladder";
import { addMonths } from "../billing/billing.service";

/** Which reminder threshold (e.g. 60/30/7 days) is due now and not yet sent. */
export function dueReminderThreshold(expiresAt: Date, thresholds: number[], alreadySent: number[], now = new Date()): number | null {
  const daysLeft = (expiresAt.getTime() - now.getTime()) / 86_400_000;
  if (daysLeft <= 0) return null;
  // Smallest threshold we've crossed that hasn't been sent (so a late run sends 7, not 60).
  const crossed = thresholds.filter((t) => daysLeft <= t && !alreadySent.includes(t)).sort((a, b) => a - b);
  return crossed[0] ?? null;
}

export async function credentialExpiryJob(now = new Date()) {
  const config = await getMonetizationConfig();
  const thresholds = config.credentialing.credentialReminderDays;
  const result = { reminders: 0, expired: 0, downgraded: 0 };

  const verified = await withRls(SYSTEM, (tx) => tx.externalCredential.findMany({ where: { status: "VERIFIED" } }));
  for (const c of verified) {
    if (c.expiresAt <= now) {
      const affected = await withRls(SYSTEM, async (tx) => {
        await tx.externalCredential.update({ where: { id: c.id }, data: { status: "EXPIRED" } });
        await writeAuditLogTx(tx, { action: "CREDENTIAL_EXTERNAL_EXPIRED", resource: "ExternalCredential", resourceId: c.id, metadata: { mentorId: c.userId } });
        const stillValid = await tx.externalCredential.count({ where: { userId: c.userId, status: "VERIFIED", expiresAt: { gt: now } } });
        return stillValid ? null : downgradeFromGuide(tx, c.userId, "External credential expired");
      });
      result.expired++;
      if (affected) {
        result.downgraded++;
        await notifyGuideMenteesOfReassignment(affected);
        const mentor = await prisma.user.findUnique({ where: { id: c.userId }, select: { email: true } });
        if (mentor) {
          await sendNotificationEmail(mentor.email, "Your credential has expired", [
            "Your external credential on file has expired, so your profile is now Certified Alongside Mentor (Level 2) and Guide mentees have been helped to find a new Guide.",
            "Upload your renewed credential to return to Credentialed Guide.",
          ], { label: "Update credential", url: `${FRONTEND_URL}/mentor/ladder` });
        }
      }
      continue;
    }
    const threshold = dueReminderThreshold(c.expiresAt, thresholds, c.remindersSent, now);
    if (threshold === null) continue;
    const mentor = await prisma.user.findUnique({ where: { id: c.userId }, select: { email: true } });
    if (mentor) {
      // A retry can run days after the threshold, so state the real time left.
      const daysLeft = Math.ceil((c.expiresAt.getTime() - now.getTime()) / 86_400_000);
      const sentOk = await sendNotificationEmail(mentor.email, `Your credential expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`, [
        `Your ${c.credentialType.replace(/_/g, " ").toLowerCase()} credential expires on ${c.expiresAt.toDateString()}.`,
        "Upload the renewal before then to keep your Credentialed Guide status and your Guide mentees.",
      ], { label: "Update credential", url: `${FRONTEND_URL}/mentor/ladder` });
      if (!sentOk) continue; // not marked as sent, so the next run tries again
    }
    // Mark every threshold at or above this one as handled.
    const sent = [...new Set([...c.remindersSent, ...thresholds.filter((t) => t >= threshold)])];
    await withRls(SYSTEM, (tx) => tx.externalCredential.update({ where: { id: c.id }, data: { remindersSent: sent } }));
    result.reminders++;
  }
  return result;
}

/**
 * Next due date after a renewal: counted from the later of today and the old
 * due date. Counting from the old date alone would leave a late recertifier
 * already overdue (or nearly) for the next cycle. Month-end safe: the day is
 * clamped to the target month's length (Jan 31 + 1 month → Feb 28/29).
 */
export function nextRecertDue(previousDue: Date, now: Date, months: number): Date {
  return addMonths(new Date(Math.max(previousDue.getTime(), now.getTime())), months);
}

/**
 * Annual recertification: when recertDueAt passes, the mentor must re-pass
 * the core modules (refresher) and clear a background re-check. Until then
 * matching is paused via recertPaused (separate from incident pauses, so
 * resolving an incident can't lift it and recertifying always does).
 * A completion/check newer than 12 months satisfies it.
 */
export async function recertificationJob(now = new Date()) {
  const config = await getMonetizationConfig();
  const windowStart = new Date(now.getTime() - config.credentialing.recertificationMonths * 30.44 * 86_400_000);
  const due = await withRls(SYSTEM, (tx) => tx.mentorCredentialProfile.findMany({ where: { level: { gte: 1 }, recertDueAt: { lte: now } } }));
  let paused = 0;
  let renewed = 0;
  for (const p of due) {
    await withRls(SYSTEM, async (tx) => {
      const core = await tx.trainingModule.findMany({ where: { tier: "CORE", active: true }, select: { id: true, version: true } });
      const passes = await tx.trainingCompletion.findMany({
        where: { userId: p.userId, passed: true, completedAt: { gte: windowStart }, moduleId: { in: core.map((c: any) => c.id) } },
        select: { moduleId: true, moduleVersion: true },
      });
      // Only a pass at the module's current version counts (same rule as the ladder).
      const versionPassed = new Map(passes.map((c: any) => [c.moduleId, c.moduleVersion]));
      const refresherDone = core.every((c: any) => versionPassed.get(c.id) === c.version);
      const bg = await tx.backgroundCheck.count({ where: { userId: p.userId, status: "CLEAR", updatedAt: { gte: windowStart } } });
      if (refresherDone && bg > 0) {
        const next = nextRecertDue(p.recertDueAt!, now, config.credentialing.recertificationMonths);
        await tx.mentorCredentialProfile.update({ where: { id: p.id }, data: { recertDueAt: next, recertPaused: false } });
        await writeAuditLogTx(tx, { action: "CREDENTIAL_RECERTIFIED", resource: "MentorCredentialProfile", resourceId: p.userId });
        renewed++;
      } else if (!p.recertPaused) {
        await tx.mentorCredentialProfile.update({ where: { id: p.id }, data: { recertPaused: true } });
        await writeAuditLogTx(tx, { action: "CREDENTIAL_RECERT_OVERDUE_PAUSED", resource: "MentorCredentialProfile", resourceId: p.userId });
        paused++;
      }
    });
  }
  return { paused, renewed };
}

/** Recompute mentoring minutes (Level 2 requirement) for leveled mentors. */
export async function mentoringMinutesJob() {
  const profiles = await withRls(SYSTEM, (tx) => tx.mentorCredentialProfile.findMany({ where: { level: { gte: 1 } }, select: { userId: true } }));
  for (const { userId } of profiles) {
    const live = await withRls(SYSTEM, (tx) => tx.liveSession.aggregate({ where: { mentorId: userId, status: "COMPLETED" }, _sum: { actualMinutes: true } }));
    const rows = await prisma.$queryRaw<{ days: bigint }[]>`
      SELECT COUNT(DISTINCT (m."conversationId", date_trunc('day', m."createdAt"))) AS days
      FROM "Message" m
      JOIN "Conversation" c ON c.id = m."conversationId"
      JOIN "Match" mt ON mt.id = c."matchId"
      WHERE m."senderId" = ${userId} AND mt."mentorId" = ${userId}`;
    const minutes = estimateMentoringMinutes(live._sum.actualMinutes ?? 0, Number(rows[0]?.days ?? 0));
    await withRls(SYSTEM, (tx) => tx.mentorCredentialProfile.update({ where: { userId }, data: { mentoringMinutes: minutes } }));
  }
  return { mentors: profiles.length };
}
