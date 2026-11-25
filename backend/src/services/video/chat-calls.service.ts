/**
 * Video/voice calls from a chat conversation, on the same private provider
 * as live Guide sessions (VIDEO_PROVIDER — see services/billing/video-provider.ts).
 *
 * - Only the match's two participants can get a link, under the same rules
 *   as sending a message (active match; seekers need the canChat entitlement
 *   when pricing_v2 is on).
 * - One room per conversation at a time: random 128-bit name, valid for
 *   CALL_ROOM_TTL_MINUTES. Both people get the same room while it's valid;
 *   after that a fresh room is created. A concurrent start can't create two.
 * - Personal join links; the mentee's name follows their anonymity settings;
 *   recording is off (provider settings); every join is audited.
 */

import { prisma } from "../../lib/prisma";
import { writeAuditLog } from "../../lib/audit";
import { getUserEntitlements } from "../billing/entitlements";
import { getVideoProvider, newRoomName } from "../billing/video-provider";
import { videoDisplayName } from "../billing/live-sessions.service";

export const CALL_ROOM_TTL_MINUTES = 120;
/** Don't hand out a room that's about to expire mid-call. */
export const CALL_ROOM_MIN_REMAINING_MINUTES = 15;

export class CallError extends Error {
  constructor(message: string, public status = 400, public code?: string) {
    super(message);
  }
}

export function roomNeedsRefresh(expiresAt: Date | null, now: Date): boolean {
  return !expiresAt || expiresAt.getTime() - now.getTime() < CALL_ROOM_MIN_REMAINING_MINUTES * 60_000;
}

export async function joinChatCall(conversationId: string, userId: string, opts: { voiceOnly?: boolean; ip?: string } = {}, now = new Date()) {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: { match: { select: { seekerId: true, mentorId: true, status: true } } },
  });
  // Same response for "doesn't exist" and "not yours": no probing.
  if (!conversation || (conversation.match.seekerId !== userId && conversation.match.mentorId !== userId)) {
    throw new CallError("Conversation not found.", 404);
  }
  if (conversation.match.status === "COMPLETED" || conversation.match.status === "DECLINED") {
    throw new CallError("This match has ended.", 400);
  }
  const isMentor = userId === conversation.match.mentorId;
  if (!isMentor) {
    const ent = await getUserEntitlements(userId);
    if (!ent.entitlements.canChat) throw new CallError("Your free trial has ended. Choose a plan to keep talking.", 402, "PAYWALL");
  }

  const provider = getVideoProvider();

  // Claim a fresh room only if the current one is missing/expiring. The
  // conditional update means two simultaneous starts end up in one room.
  if (roomNeedsRefresh(conversation.callRoomExpiresAt, now)) {
    const cutoff = new Date(now.getTime() + CALL_ROOM_MIN_REMAINING_MINUTES * 60_000);
    await prisma.conversation.updateMany({
      where: {
        id: conversation.id,
        OR: [{ callRoomExpiresAt: null }, { callRoomExpiresAt: { lt: cutoff } }],
      },
      data: {
        callRoomName: newRoomName(),
        callRoomProvider: provider.name,
        callRoomExpiresAt: new Date(now.getTime() + CALL_ROOM_TTL_MINUTES * 60_000),
      },
    });
  }
  const current = await prisma.conversation.findUniqueOrThrow({
    where: { id: conversation.id },
    select: { callRoomName: true, callRoomExpiresAt: true },
  });

  const room = {
    roomName: current.callRoomName!,
    // nbf a little in the past tolerates clock skew between us and the provider.
    notBefore: new Date(now.getTime() - 5 * 60_000),
    expiresAt: current.callRoomExpiresAt!,
    voiceOnly: Boolean(opts.voiceOnly),
  };
  const me = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, settings: true } });

  await provider.ensureRoom(room);
  const url = await provider.joinUrl(room, { id: userId, displayName: videoDisplayName(me, isMentor ? "mentor" : "mentee"), isHost: isMentor });

  void writeAuditLog({
    userId,
    action: "BILLING_CHAT_CALL_JOINED",
    resource: "Conversation",
    resourceId: conversation.id,
    ipAddress: opts.ip,
    metadata: { provider: provider.name, voiceOnly: Boolean(opts.voiceOnly), asMentor: isMentor },
  });

  return { url, provider: provider.name, expiresAt: room.expiresAt };
}
