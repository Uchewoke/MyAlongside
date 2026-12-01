/**
 * Ongoing quality: mentee ratings (weeks 2/6/12), safety incidents, crisis
 * escalation, and conversation audits.
 *
 * Incidents automatically pause the mentor's matching AND payouts while
 * under review. Admins can read a conversation only through a flagged
 * ConversationAudit, and every read is logged with the stated reason.
 */

import { prisma } from "../../lib/prisma";
import { withRls, SYSTEM, adminCtx, type Tx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig } from "../../lib/platform-settings";
import { dueRatingWeeks, rollingRating } from "./ladder";
import { setStep, CredentialError } from "./credentialing.service";
import { sendNotificationEmail } from "../email.service";
import { monthKey } from "../billing/billing.service";

// ── Ratings ───────────────────────────────────────────────────────────────────

export async function dueRatings(menteeId: string) {
  const config = await getMonetizationConfig();
  const matches = await prisma.match.findMany({
    where: { seekerId: menteeId, status: { in: ["ACTIVE", "PAUSED", "COMPLETED"] } },
    select: { id: true, mentorId: true, activatedAt: true, createdAt: true, mentor: { select: { name: true } } },
  });
  const ratings = await withRls({ role: "SEEKER", userId: menteeId }, (tx) => tx.mentorRating.findMany({ where: { menteeId }, select: { matchId: true, week: true } }));
  return matches.flatMap((m) => {
    const done = ratings.filter((r: any) => r.matchId === m.id).map((r: any) => r.week);
    return dueRatingWeeks(m.activatedAt ?? m.createdAt, done, config.credentialing.ratingWeeks).map((week) => ({ matchId: m.id, mentorName: m.mentor.name, week }));
  });
}

export async function recomputeMentorRating(tx: Tx, mentorId: string) {
  const scores = await tx.mentorRating.findMany({ where: { mentorId, createdAt: { gte: new Date(Date.now() - 365 * 86_400_000) } }, select: { score: true } });
  const { average, count } = rollingRating(scores.map((s: any) => s.score));
  // Keep the legacy MentorProfile fields in sync for existing UI.
  await tx.mentorProfile.updateMany({ where: { userId: mentorId }, data: { rating: average ?? 0, reviewCount: count } });
  return { average, count };
}

export async function submitRating(menteeId: string, input: { matchId: string; week: number; score: number; comment?: string }) {
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) throw new CredentialError("Ratings are 1 to 5.");
  const match = await prisma.match.findUnique({ where: { id: input.matchId } });
  if (!match || match.seekerId !== menteeId) throw new CredentialError("Match not found.", 404);
  const config = await getMonetizationConfig();
  const due = dueRatingWeeks(match.activatedAt ?? match.createdAt, [], config.credentialing.ratingWeeks);
  if (!due.includes(input.week)) throw new CredentialError("This rating isn't open yet.", 409);

  await withRls(SYSTEM, async (tx) => {
    const exists = await tx.mentorRating.findUnique({ where: { matchId_week: { matchId: match.id, week: input.week } } });
    if (exists) throw new CredentialError("You've already rated this check-in.", 409);
    const r = await tx.mentorRating.create({
      data: { matchId: match.id, menteeId, mentorId: match.mentorId, week: input.week, score: input.score, comment: input.comment?.slice(0, 1000) ?? null },
    });
    await recomputeMentorRating(tx, match.mentorId);
    await writeAuditLogTx(tx, { userId: menteeId, action: "CREDENTIAL_RATING_SUBMITTED", resource: "MentorRating", resourceId: r.id, metadata: { week: input.week } });
  });
}

// ── Safety incidents ──────────────────────────────────────────────────────────

const INCIDENT_CATEGORIES = ["boundary_violation", "harassment", "out_of_scope_advice", "privacy_breach", "solicitation", "unsafe_response", "other"] as const;

async function setPause(tx: Tx, mentorId: string, paused: boolean) {
  await tx.mentorCredentialProfile.upsert({
    where: { userId: mentorId },
    create: { userId: mentorId, matchingPaused: paused, payoutsPaused: paused },
    update: { matchingPaused: paused, payoutsPaused: paused },
  });
}

/** Max reports one person can file per rolling 24 hours (abuse brake; real emergencies use Escalate). */
export const MAX_REPORTS_PER_DAY = 3;

/**
 * A mentee reports their mentor. Only the mentee of a real match can report,
 * and the mentor is paused automatically only when they have actually been
 * in contact with this mentee (sent at least one message). Otherwise the
 * report is recorded and the safety team triages it before any pause — so
 * nobody can freeze a mentor they have never interacted with.
 */
export async function reportIncident(reporterId: string, input: { mentorId: string; matchId: string; category: string; description: string }) {
  if (!INCIDENT_CATEGORIES.includes(input.category as any)) throw new CredentialError("Choose a category.");
  const m = await prisma.match.findUnique({
    where: { id: input.matchId },
    select: { seekerId: true, mentorId: true, conversation: { select: { id: true } } },
  });
  if (!m || m.mentorId !== input.mentorId || m.seekerId !== reporterId) throw new CredentialError("Match not found.", 404);

  const since = new Date(Date.now() - 86_400_000);
  const mentorHasContacted = m.conversation
    ? (await prisma.message.count({ where: { conversationId: m.conversation.id, senderId: m.mentorId } })) > 0
    : false;

  const incident = await withRls(SYSTEM, async (tx) => {
    const recent = await tx.safetyIncident.count({ where: { reporterId, createdAt: { gte: since } } });
    if (recent >= MAX_REPORTS_PER_DAY) {
      throw new CredentialError("You've sent several reports today. If someone is in danger, use Escalate or call 911.", 429);
    }
    const i = await tx.safetyIncident.create({
      data: { mentorId: input.mentorId, reporterId, matchId: input.matchId, category: input.category, description: input.description.slice(0, 4000), pausesMentor: mentorHasContacted },
    });
    if (mentorHasContacted) await setPause(tx, input.mentorId, true);
    await writeAuditLogTx(tx, {
      userId: reporterId,
      action: "SAFETY_INCIDENT_REPORTED",
      resource: "SafetyIncident",
      resourceId: i.id,
      metadata: { mentorId: input.mentorId, category: input.category, autoPaused: mentorHasContacted },
    });
    return i;
  });
  await notifySafetyTeam(`New safety incident (${input.category})`, [
    mentorHasContacted
      ? `Incident ${incident.id} was reported. The mentor's matching and payouts are paused until it's reviewed.`
      : `Incident ${incident.id} was reported about a mentor who hasn't messaged this mentee. Nothing was paused automatically; please triage.`,
  ]);
  return { id: incident.id, autoPaused: mentorHasContacted };
}

export async function adminUpdateIncident(adminId: string, incidentId: string, status: "UNDER_REVIEW" | "SUBSTANTIATED" | "UNSUBSTANTIATED", notes?: string) {
  await withRls(adminCtx(adminId), async (tx) => {
    const i = await tx.safetyIncident.findUnique({ where: { id: incidentId } });
    if (!i) throw new CredentialError("Incident not found.", 404);
    const resolved = status === "SUBSTANTIATED" || status === "UNSUBSTANTIATED";
    await tx.safetyIncident.update({
      where: { id: i.id },
      data: { status, triageNotes: notes?.slice(0, 4000) ?? i.triageNotes, reviewerId: adminId, resolvedAt: resolved ? new Date() : null },
    });
    // Triage between open states (REPORTED → UNDER_REVIEW) never changes the
    // pause: a report filed without an automatic pause must not start one just
    // because someone looked at it. Resolving or reopening re-evaluates it, and
    // the mentor stays paused only for a substantiated incident or an open
    // report that itself justified a pause.
    // Re-evaluate whenever an incident crosses between open and resolved, in
    // EITHER direction: reopening a resolved pausing report must re-pause.
    const wasResolved = i.status === "SUBSTANTIATED" || i.status === "UNSUBSTANTIATED";
    let mentorPaused: boolean | undefined;
    if (resolved || wasResolved) {
      const [openPausing, substantiated] = await Promise.all([
        tx.safetyIncident.count({ where: { mentorId: i.mentorId, status: { in: ["REPORTED", "UNDER_REVIEW"] }, pausesMentor: true } }),
        tx.safetyIncident.count({ where: { mentorId: i.mentorId, status: "SUBSTANTIATED" } }),
      ]);
      mentorPaused = openPausing > 0 || substantiated > 0;
      await setPause(tx, i.mentorId, mentorPaused);
    }
    await writeAuditLogTx(tx, {
      userId: adminId,
      action: mentorPaused === false ? "SAFETY_MENTOR_REINSTATED" : `SAFETY_INCIDENT_${status}`,
      resource: "SafetyIncident",
      resourceId: i.id,
      beforeState: { status: i.status },
      afterState: { status, ...(mentorPaused === undefined ? {} : { mentorPaused }) },
    });
  });
}

/** Admin can also lift a pause explicitly (e.g. after a substantiated incident was remediated). */
export async function adminSetMentorPause(adminId: string, mentorId: string, paused: boolean, reason: string) {
  await withRls(adminCtx(adminId), async (tx) => {
    await setPause(tx, mentorId, paused);
    await writeAuditLogTx(tx, { userId: adminId, action: paused ? "SAFETY_MENTOR_SUSPENDED" : "SAFETY_MENTOR_REINSTATED", resource: "MentorCredentialProfile", resourceId: mentorId, metadata: { reason: reason.slice(0, 500) } });
  });
}

// ── Crisis escalation (the in-app "Escalate" button) ──────────────────────────

export async function escalateCrisis(reporterId: string, matchId: string, note: string) {
  const m = await prisma.match.findUnique({ where: { id: matchId } });
  if (!m || (m.mentorId !== reporterId && m.seekerId !== reporterId)) throw new CredentialError("Match not found.", 404);
  await withRls(SYSTEM, (tx) =>
    writeAuditLogTx(tx, { userId: reporterId, action: "SAFETY_CRISIS_ESCALATED", resource: "Match", resourceId: matchId, metadata: { note: note.slice(0, 1000) } })
  );
  // The escalation is already recorded. Tell the caller whether anyone was
  // actually emailed, so the UI never promises help that isn't coming.
  const safetyTeamNotified = await notifySafetyTeam("URGENT: crisis escalation", [`A crisis escalation was raised on match ${matchId}. Review it now in the admin console.`]);
  return {
    safetyTeamNotified,
    resources: [
      { label: "988 Suicide & Crisis Lifeline", action: "Call or text 988" },
      { label: "Emergency services", action: "Call 911 if anyone is in immediate danger" },
    ],
  };
}

/** True only if the email provider accepted the alert for at least one recipient. */
async function notifySafetyTeam(subject: string, lines: string[]): Promise<boolean> {
  const to = (process.env.SAFETY_NOTIFY_TO?.trim() || process.env.NOTIFY_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  const results = await Promise.all(to.map((addr) => sendNotificationEmail(addr, subject, lines).catch(() => false)));
  const notified = results.some(Boolean);
  if (!notified) console.error(`[safety] ALERT NOT SENT (${to.length} recipients configured): ${subject}`);
  return notified;
}

// ── Conversation audits ───────────────────────────────────────────────────────

/** Job: sample random active conversations of leveled mentors for this month. */
export async function sampleMonthlyAudits(now = new Date()): Promise<number> {
  const config = await getMonetizationConfig();
  const periodMonth = monthKey(now);
  const leveled = await withRls(SYSTEM, (tx) => tx.mentorCredentialProfile.findMany({ where: { level: { gte: 1 } }, select: { userId: true } }));
  const conversations = await prisma.conversation.findMany({
    where: { match: { status: "ACTIVE", mentorId: { in: leveled.map((l: any) => l.userId) } } },
    select: { id: true, match: { select: { mentorId: true } } },
  });
  const shuffled = conversations.sort(() => Math.random() - 0.5).slice(0, config.credentialing.monthlyAuditSampleSize);
  let created = 0;
  await withRls(SYSTEM, async (tx) => {
    for (const c of shuffled) {
      const exists = await tx.conversationAudit.findUnique({ where: { conversationId_periodMonth: { conversationId: c.id, periodMonth } } });
      if (exists) continue;
      await tx.conversationAudit.create({ data: { conversationId: c.id, mentorId: c.match.mentorId, selectionReason: "random_monthly", periodMonth } });
      created++;
    }
  });
  return created;
}

export async function requestSupervisorReview(adminId: string, mentorId: string, conversationId: string, slot: 1 | 2) {
  const conv = await prisma.conversation.findUnique({ where: { id: conversationId }, select: { match: { select: { mentorId: true } } } });
  if (!conv || conv.match.mentorId !== mentorId) throw new CredentialError("Conversation not found for this mentor.", 404);
  return withRls(adminCtx(adminId), async (tx) => {
    const a = await tx.conversationAudit.create({
      data: { conversationId, mentorId, selectionReason: `supervisor_review_${slot}`, periodMonth: `supervisor-${slot}-${mentorId}` },
    });
    await setStep(tx, mentorId, slot === 1 ? "supervisor_review_1" : "supervisor_review_2", "PENDING", { reviewerId: adminId, notes: `Audit ${a.id}` });
    return { id: a.id };
  });
}

/** Queue view: metadata only — no message content. */
export async function listAudits(adminId: string) {
  return withRls(adminCtx(adminId), (tx) => tx.conversationAudit.findMany({ where: { reviewedAt: null }, orderBy: { createdAt: "asc" }, take: 200 }));
}

/**
 * Reading content requires a stated reason. The audit becomes "flagged" and
 * every read writes an AuditLog row with that reason.
 */
export async function readAuditedConversation(adminId: string, auditId: string, reason: string) {
  if (reason.trim().length < 10) throw new CredentialError("State why you need to read this conversation.");
  const audit = await withRls(adminCtx(adminId), async (tx) => {
    const a = await tx.conversationAudit.findUnique({ where: { id: auditId } });
    if (!a) throw new CredentialError("Audit not found.", 404);
    await tx.conversationAudit.update({ where: { id: a.id }, data: { flagged: true, flagReason: a.flagReason ?? reason.slice(0, 500) } });
    await writeAuditLogTx(tx, { userId: adminId, action: "SAFETY_CONVERSATION_READ", resource: "Conversation", resourceId: a.conversationId, metadata: { auditId: a.id, reason: reason.slice(0, 500) } });
    return a;
  });
  const messages = await prisma.message.findMany({
    where: { conversationId: audit.conversationId },
    orderBy: { createdAt: "asc" },
    take: 500,
    select: { id: true, content: true, createdAt: true, senderId: true },
  });
  return {
    audit,
    // Sender shown as role only, so the reviewer sees what they need without identities.
    messages: messages.map((m) => ({ id: m.id, content: m.content, createdAt: m.createdAt, from: m.senderId === audit.mentorId ? "mentor" : "mentee" })),
  };
}

export async function recordAuditOutcome(adminId: string, auditId: string, outcome: "pass" | "concern" | "fail", notes?: string) {
  await withRls(adminCtx(adminId), async (tx) => {
    const a = await tx.conversationAudit.findUnique({ where: { id: auditId } });
    if (!a) throw new CredentialError("Audit not found.", 404);
    if (!a.flagged) throw new CredentialError("Open the conversation (with a reason) before recording an outcome.", 409);
    await tx.conversationAudit.update({ where: { id: a.id }, data: { outcome, notes: notes?.slice(0, 2000) ?? null, reviewerId: adminId, reviewedAt: new Date() } });
    const slot = a.selectionReason === "supervisor_review_1" ? "supervisor_review_1" : a.selectionReason === "supervisor_review_2" ? "supervisor_review_2" : null;
    if (slot) await setStep(tx, a.mentorId, slot, outcome === "pass" ? "PASSED" : "FAILED", { reviewerId: adminId, notes: notes ?? null });
    await writeAuditLogTx(tx, { userId: adminId, action: "SAFETY_AUDIT_RECORDED", resource: "ConversationAudit", resourceId: a.id, metadata: { outcome } });
  });
}

export async function listIncidents(adminId: string) {
  return withRls(adminCtx(adminId), (tx) => tx.safetyIncident.findMany({ orderBy: { createdAt: "desc" }, take: 200 }));
}
