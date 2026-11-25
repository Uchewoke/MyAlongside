/**
 * Guide live sessions: availability, booking, allowance, confirmation,
 * no-shows and disputes.
 *
 * Rules (times configurable in config/monetization.ts where they affect pay):
 *  - Booking consumes one session from the monthly allowance immediately.
 *  - Mentee cancels ≥ 24h before start → allowance refunded. < 24h → it counts.
 *  - Mentor cancels, or mentor no-show → allowance refunded, admin notified.
 *  - Mentee no-show (reported by the mentor after start) → counts, no mentor pay.
 *  - Completion: mentor confirms (with minutes). Mentee confirms, or it
 *    auto-confirms 48h after the mentor's confirmation unless disputed.
 *  - Pay rule (payouts module): COMPLETED with actualMinutes ≥ 30.
 */

import { withRls, SYSTEM, type Tx } from "../../lib/rls";
import { prisma } from "../../lib/prisma";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig, isFeatureEnabled } from "../../lib/platform-settings";
import { BillingError, addMonths } from "./billing.service";
import { getUserEntitlements } from "./entitlements";
import { getVideoProvider, newRoomName } from "./video-provider";

const CANCEL_FREE_HOURS = 24;
const MIN_LEAD_MINUTES = 120;

export interface AvailabilityWindow {
  weekday: number;
  startMinute: number;
  endMinute: number;
  timezone: string;
}

/** Weekday + minute-of-day of an instant in an IANA timezone. */
export function localWeekdayMinute(at: Date, timeZone: string): { weekday: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { weekday, minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** True when [startsAt, startsAt+duration) sits entirely inside one availability window. */
export function fitsAvailability(windows: AvailabilityWindow[], startsAt: Date, durationMinutes: number): boolean {
  return windows.some((w) => {
    const { weekday, minute } = localWeekdayMinute(startsAt, w.timezone);
    return weekday === w.weekday && minute >= w.startMinute && minute + durationMinutes <= w.endMinute;
  });
}

export async function setAvailability(mentorId: string, windows: AvailabilityWindow[]): Promise<void> {
  for (const w of windows) {
    if (w.weekday < 0 || w.weekday > 6 || w.startMinute < 0 || w.endMinute > 1440 || w.endMinute <= w.startMinute) {
      throw new BillingError("Invalid availability window.");
    }
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: w.timezone });
    } catch {
      throw new BillingError(`Unknown timezone ${w.timezone}.`);
    }
  }
  await withRls(SYSTEM, async (tx) => {
    await tx.mentorAvailability.deleteMany({ where: { mentorId } });
    if (windows.length) await tx.mentorAvailability.createMany({ data: windows.map((w) => ({ ...w, mentorId })) });
    await writeAuditLogTx(tx, { userId: mentorId, action: "BILLING_AVAILABILITY_UPDATED", resource: "MentorAvailability", metadata: { windows: windows.length } });
  });
}

export async function getAvailability(viewerId: string, mentorId: string) {
  return withRls({ role: "SEEKER", userId: viewerId }, (tx) => tx.mentorAvailability.findMany({ where: { mentorId } }));
}

/** Monthly allowance roll for non-Stripe Guide seats (Stripe seats roll on the invoice period). */
async function rollAllowanceIfDue(tx: Tx, subscriptionId: string, now: Date) {
  const sub = await tx.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
  if (sub.source !== "STRIPE" && now >= addMonths(sub.allowancePeriodStart, 1)) {
    let start = sub.allowancePeriodStart;
    while (now >= addMonths(start, 1)) start = addMonths(start, 1);
    return tx.subscription.update({ where: { id: sub.id }, data: { liveSessionsUsed: 0, allowancePeriodStart: start } });
  }
  return sub;
}

export async function bookSession(input: { menteeId: string; mentorId: string; startsAt: Date; mode: "VIDEO" | "VOICE" }) {
  const ent = await getUserEntitlements(input.menteeId);
  if (!ent.entitlements.canBookLive || !ent.subscriptionId) throw new BillingError("Live sessions are part of the Guide plan.", 402);

  const now = new Date();
  if (input.startsAt.getTime() < now.getTime() + MIN_LEAD_MINUTES * 60_000) {
    throw new BillingError("Please book at least 2 hours ahead.");
  }
  const match = await prisma.match.findFirst({ where: { seekerId: input.menteeId, mentorId: input.mentorId, status: "ACTIVE" } });
  if (!match) throw new BillingError("You can only book with your current mentor.", 403);

  const credentialing = await isFeatureEnabled("credentialing_v2");
  const duration = 45;

  return withRls(SYSTEM, async (tx) => {
    // Serialize bookings per mentor: without this, two simultaneous bookings
    // both pass the clash check below (READ COMMITTED) and double-book the slot.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`booking:${input.mentorId}`}))`;
    if (credentialing) {
      const profile = await tx.mentorCredentialProfile.findUnique({ where: { userId: input.mentorId } });
      if (!profile || profile.level < 3 || profile.matchingPaused || profile.recertPaused) throw new BillingError("This mentor can't host live sessions right now.", 403);
    }
    const windows = await tx.mentorAvailability.findMany({ where: { mentorId: input.mentorId } });
    if (!fitsAvailability(windows, input.startsAt, duration)) throw new BillingError("That time is outside your mentor's availability.");

    const end = new Date(input.startsAt.getTime() + duration * 60_000);
    const clash = await tx.liveSession.findFirst({
      where: {
        mentorId: input.mentorId,
        status: "BOOKED",
        startsAt: { lt: end, gt: new Date(input.startsAt.getTime() - duration * 60_000) },
      },
    });
    if (clash) throw new BillingError("That slot was just taken. Please pick another time.", 409);

    const sub = await rollAllowanceIfDue(tx, ent.subscriptionId!, now);
    const allowance = ent.entitlements.liveSessionsPerMonth;
    // Conditional increment: concurrent bookings can't exceed the allowance.
    const claimed = await tx.subscription.updateMany({
      where: { id: sub.id, liveSessionsUsed: { lt: allowance } },
      data: { liveSessionsUsed: { increment: 1 } },
    });
    if (claimed.count !== 1) throw new BillingError("You've used this month's live sessions. Your allowance resets with your next billing period.", 409);

    const session = await tx.liveSession.create({
      data: { menteeId: input.menteeId, mentorId: input.mentorId, subscriptionId: sub.id, matchId: match.id, startsAt: input.startsAt, durationMinutes: duration, mode: input.mode },
    });
    await writeAuditLogTx(tx, { userId: input.menteeId, action: "BILLING_LIVE_SESSION_BOOKED", resource: "LiveSession", resourceId: session.id });
    return session;
  });
}

async function refundAllowance(tx: Tx, session: { id: string; subscriptionId: string; countsAgainstAllowance: boolean }) {
  if (!session.countsAgainstAllowance) return;
  await tx.subscription.updateMany({ where: { id: session.subscriptionId, liveSessionsUsed: { gt: 0 } }, data: { liveSessionsUsed: { decrement: 1 } } });
  await tx.liveSession.update({ where: { id: session.id }, data: { countsAgainstAllowance: false } });
}

async function loadForParticipant(tx: Tx, sessionId: string, userId: string) {
  const s = await tx.liveSession.findUnique({ where: { id: sessionId } });
  if (!s || (s.menteeId !== userId && s.mentorId !== userId)) throw new BillingError("Session not found.", 404);
  return s;
}

export async function cancelSession(sessionId: string, userId: string) {
  return withRls(SYSTEM, async (tx) => {
    const s = await loadForParticipant(tx, sessionId, userId);
    if (s.status !== "BOOKED") throw new BillingError("Only booked sessions can be canceled.", 409);
    const now = new Date();
    // After the start time a session can only be confirmed, reported as a
    // no-show, or disputed — cancelling would silently skip the mentor's pay.
    if (s.startsAt <= now) throw new BillingError("This session has already started. Confirm it, report a no-show, or dispute it instead.", 409);
    await tx.liveSession.update({ where: { id: s.id }, data: { status: "CANCELED", canceledAt: now, canceledById: userId } });
    const late = s.startsAt.getTime() - now.getTime() < CANCEL_FREE_HOURS * 3_600_000;
    const byMentor = userId === s.mentorId;
    if (byMentor || !late) await refundAllowance(tx, s);
    await writeAuditLogTx(tx, { userId, action: "BILLING_LIVE_SESSION_CANCELED", resource: "LiveSession", resourceId: s.id, metadata: { byMentor, late } });
  });
}

export async function reportNoShow(sessionId: string, reporterId: string) {
  return withRls(SYSTEM, async (tx) => {
    const s = await loadForParticipant(tx, sessionId, reporterId);
    if (s.status !== "BOOKED" || s.startsAt > new Date()) throw new BillingError("No-shows can be reported after the start time.", 409);
    // Once the mentor has confirmed the session happened, a disagreement is a
    // dispute (reviewed by a person), not a no-show that cancels their pay.
    if (s.mentorConfirmedAt) {
      throw new BillingError(
        reporterId === s.mentorId
          ? "You've already confirmed this session happened, so it can't be reported as a no-show. If you confirmed by mistake, please contact support."
          : "Your mentor has confirmed this session. If it didn't happen, please dispute it instead.",
        409
      );
    }
    const mentorReported = reporterId === s.mentorId;
    await tx.liveSession.update({ where: { id: s.id }, data: { status: mentorReported ? "NO_SHOW_MENTEE" : "NO_SHOW_MENTOR" } });
    if (!mentorReported) await refundAllowance(tx, s);
    await writeAuditLogTx(tx, { userId: reporterId, action: mentorReported ? "BILLING_LIVE_SESSION_NO_SHOW_MENTEE" : "BILLING_LIVE_SESSION_NO_SHOW_MENTOR", resource: "LiveSession", resourceId: s.id });
  });
}

export async function confirmSession(sessionId: string, userId: string, actualMinutes?: number) {
  const config = await getMonetizationConfig();
  return withRls(SYSTEM, async (tx) => {
    const s = await loadForParticipant(tx, sessionId, userId);
    if (s.status !== "BOOKED") throw new BillingError("This session can't be confirmed.", 409);
    const sessionEnd = new Date(s.startsAt.getTime() + s.durationMinutes * 60_000);
    if (new Date() < s.startsAt) throw new BillingError("You can confirm once the session has started.", 409);

    const now = new Date();
    if (userId === s.mentorId) {
      if (!actualMinutes || actualMinutes < 1 || actualMinutes > 120) throw new BillingError("Enter how many minutes the session ran.");
      await tx.liveSession.update({
        where: { id: s.id },
        data: { mentorConfirmedAt: now, actualMinutes, autoConfirmAt: new Date(Math.max(now.getTime(), sessionEnd.getTime()) + config.payouts.sessionAutoConfirmHours * 3_600_000) },
      });
    } else {
      if (!s.mentorConfirmedAt) throw new BillingError("Your mentor needs to confirm the session first.", 409);
      await tx.liveSession.update({ where: { id: s.id }, data: { menteeConfirmedAt: now, status: "COMPLETED" } });
    }
    const updated = await tx.liveSession.findUniqueOrThrow({ where: { id: s.id } });
    if (updated.mentorConfirmedAt && updated.menteeConfirmedAt && updated.status !== "COMPLETED") {
      await tx.liveSession.update({ where: { id: s.id }, data: { status: "COMPLETED" } });
    }
    await writeAuditLogTx(tx, { userId, action: "BILLING_LIVE_SESSION_CONFIRMED", resource: "LiveSession", resourceId: s.id, metadata: { actualMinutes } });
  });
}

export async function disputeSession(sessionId: string, menteeId: string, reason: string) {
  return withRls(SYSTEM, async (tx) => {
    const s = await loadForParticipant(tx, sessionId, menteeId);
    if (s.menteeId !== menteeId) throw new BillingError("Only the mentee can dispute a session.", 403);
    if (s.status !== "BOOKED" || !s.mentorConfirmedAt) throw new BillingError("Nothing to dispute yet.", 409);
    if (s.autoConfirmAt && s.autoConfirmAt <= new Date()) throw new BillingError("The 48-hour dispute window has closed.", 409);
    await tx.liveSession.update({ where: { id: s.id }, data: { status: "DISPUTED", disputedAt: new Date(), disputeReason: reason.slice(0, 1000) } });
    await writeAuditLogTx(tx, { userId: menteeId, action: "BILLING_LIVE_SESSION_DISPUTED", resource: "LiveSession", resourceId: s.id });
  });
}

/** Job: auto-confirm mentor-confirmed sessions whose 48h window passed without a dispute. */
export async function autoConfirmDueSessions(now = new Date()): Promise<number> {
  return withRls(SYSTEM, async (tx) => {
    const due = await tx.liveSession.findMany({ where: { status: "BOOKED", mentorConfirmedAt: { not: null }, autoConfirmAt: { lte: now } } });
    for (const s of due) {
      await tx.liveSession.update({ where: { id: s.id }, data: { status: "COMPLETED" } });
      await writeAuditLogTx(tx, { action: "BILLING_LIVE_SESSION_AUTO_CONFIRMED", resource: "LiveSession", resourceId: s.id });
    }
    return due.length;
  });
}

export async function listMySessions(userId: string) {
  const sessions = await withRls({ role: "SEEKER", userId }, (tx) =>
    tx.liveSession.findMany({ where: { OR: [{ menteeId: userId }, { mentorId: userId }] }, orderBy: { startsAt: "desc" }, take: 50 })
  );
  const others = await prisma.user.findMany({
    where: { id: { in: [...new Set(sessions.flatMap((s: any) => [s.menteeId, s.mentorId]))] } },
    select: { id: true, name: true, settings: true },
  });
  const byId = new Map(others.map((u) => [u.id, u]));
  return sessions.map((s: any) => {
    const asMentor = s.mentorId === userId;
    const other = byId.get(asMentor ? s.menteeId : s.mentorId);
    const { opens, closes } = joinWindow(s);
    return {
      id: s.id,
      role: asMentor ? "mentor" : "mentee",
      otherName: other ? videoDisplayName(other, asMentor ? "mentee" : "mentor") : "—",
      startsAt: s.startsAt,
      durationMinutes: s.durationMinutes,
      mode: s.mode,
      status: s.status,
      actualMinutes: s.actualMinutes,
      mentorConfirmedAt: s.mentorConfirmedAt,
      menteeConfirmedAt: s.menteeConfirmedAt,
      autoConfirmAt: s.autoConfirmAt,
      joinOpensAt: opens,
      joinClosesAt: closes,
    };
  });
}

// ── Joining (video) ───────────────────────────────────────────────────────────

/** Join opens 10 minutes before start and closes 15 minutes after the scheduled end. */
export const JOIN_OPENS_MINUTES = 10;
export const JOIN_GRACE_MINUTES = 15;

export function joinWindow(s: { startsAt: Date; durationMinutes: number }) {
  const opens = new Date(s.startsAt.getTime() - JOIN_OPENS_MINUTES * 60_000);
  const closes = new Date(s.startsAt.getTime() + (s.durationMinutes + JOIN_GRACE_MINUTES) * 60_000);
  return { opens, closes };
}

/** What the other participant sees. Respects the mentee's anonymity settings. */
export function videoDisplayName(user: { name: string; settings: unknown }, role: "mentor" | "mentee"): string {
  if (role === "mentor") return user.name;
  const general = ((user.settings as any)?.general ?? {}) as { anonymousMode?: boolean; displayNameMode?: string };
  if (general.anonymousMode || general.displayNameMode === "anonymous") return "Mentee";
  if (general.displayNameMode === "first-name-only") return user.name.split(/\s+/)[0] || "Mentee";
  return user.name;
}

export async function joinSession(sessionId: string, userId: string, now = new Date()): Promise<{ url: string; provider: string; closesAt: Date }> {
  const provider = getVideoProvider();

  const session = await withRls(SYSTEM, async (tx) => {
    const s = await loadForParticipant(tx, sessionId, userId);
    if (s.status !== "BOOKED") throw new BillingError("This session isn't open for joining.", 409);
    const { opens, closes } = joinWindow(s);
    if (now < opens) throw new BillingError(`You can join from ${opens.toISOString()} (10 minutes before the start).`, 409);
    if (now > closes) throw new BillingError("This session's time has passed.", 409);
    if (userId === s.mentorId) {
      const profile = await tx.mentorCredentialProfile.findUnique({ where: { userId } });
      if (profile?.matchingPaused || profile?.recertPaused) throw new BillingError("Live sessions are paused on your profile while a review or recertification is open.", 403);
    }
    if (!s.videoRoomName) {
      // Conditional claim: if both people join at once, only one room name wins.
      await tx.liveSession.updateMany({ where: { id: s.id, videoRoomName: null }, data: { videoRoomName: newRoomName(), videoProvider: provider.name } });
    }
    return tx.liveSession.findUniqueOrThrow({ where: { id: s.id } });
  });

  const { opens, closes } = joinWindow(session);
  const room = { roomName: session.videoRoomName!, notBefore: opens, expiresAt: closes, voiceOnly: session.mode === "VOICE" };
  const users = await prisma.user.findMany({ where: { id: { in: [session.menteeId, session.mentorId] } }, select: { id: true, name: true, settings: true } });
  const me = users.find((u) => u.id === userId)!;
  const isMentor = userId === session.mentorId;

  await provider.ensureRoom(room);
  const url = await provider.joinUrl(room, { id: userId, displayName: videoDisplayName(me, isMentor ? "mentor" : "mentee"), isHost: isMentor });

  await withRls(SYSTEM, (tx) =>
    writeAuditLogTx(tx, { userId, action: "BILLING_LIVE_SESSION_JOINED", resource: "LiveSession", resourceId: session.id, metadata: { provider: provider.name, asMentor: isMentor } })
  );
  return { url, provider: provider.name, closesAt: closes };
}

// ── Open slots for booking ────────────────────────────────────────────────────

const SLOT_STEP_MINUTES = 15;

/** Pure: candidate 45-minute starts inside availability, after the lead time, not clashing with bookings. */
export function computeOpenSlots(input: {
  windows: AvailabilityWindow[];
  booked: { startsAt: Date; durationMinutes: number }[];
  from: Date;
  days: number;
  durationMinutes?: number;
  limit?: number;
}): Date[] {
  const duration = input.durationMinutes ?? 45;
  const earliest = input.from.getTime() + MIN_LEAD_MINUTES * 60_000;
  const step = SLOT_STEP_MINUTES * 60_000;
  const start = Math.ceil(earliest / step) * step;
  const end = input.from.getTime() + input.days * 86_400_000;
  const out: Date[] = [];
  for (let t = start; t <= end && out.length < (input.limit ?? 200); t += step) {
    const at = new Date(t);
    if (!fitsAvailability(input.windows, at, duration)) continue;
    const clash = input.booked.some((b) => t < b.startsAt.getTime() + b.durationMinutes * 60_000 && b.startsAt.getTime() < t + duration * 60_000);
    if (!clash) out.push(at);
  }
  return out;
}

export async function openSlots(viewerId: string, mentorId: string, days = 14): Promise<Date[]> {
  if (viewerId !== mentorId) {
    const match = await prisma.match.findFirst({ where: { seekerId: viewerId, mentorId, status: "ACTIVE" } });
    if (!match) throw new BillingError("You can only book with your current mentor.", 403);
  }
  const now = new Date();
  const [windows, booked] = await withRls(SYSTEM, async (tx) => [
    await tx.mentorAvailability.findMany({ where: { mentorId } }),
    await tx.liveSession.findMany({ where: { mentorId, status: "BOOKED", startsAt: { gte: new Date(now.getTime() - 86_400_000) } }, select: { startsAt: true, durationMinutes: true } }),
  ] as const);
  return computeOpenSlots({ windows, booked, from: now, days: Math.min(Math.max(days, 1), 30) });
}
