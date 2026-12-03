import { Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { withRls, SYSTEM } from "../lib/rls";
import { AuthRequest } from "../middleware/auth.middleware";
import { getUserEntitlements } from "../services/billing/entitlements";
import { loadMentorEligibility, matchingPolicyFor, mentorIneligibleReason } from "../services/matching/eligibility";

const createSchema = z.object({
  mentorId: z.string().cuid(),
  lifeEventSlug: z.string().optional(),
  note: z.string().max(500).optional(),
});

const statusSchema = z.object({
  status: z.enum(["ACTIVE", "PAUSED", "COMPLETED", "DECLINED"]),
});

export async function createMatch(req: AuthRequest, res: Response): Promise<void> {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const seekerId = req.auth!.sub;
  const { mentorId, lifeEventSlug, note } = parsed.data;

  if (seekerId === mentorId) {
    res.status(400).json({ error: "Cannot match with yourself." });
    return;
  }

  const mentor = await prisma.user.findFirst({
    where: { id: mentorId, role: "MENTOR", isBanned: false },
  });
  if (!mentor) {
    res.status(404).json({ error: "Mentor not found." });
    return;
  }

  // pricing_v2 / credentialing_v2: plan entitlements + mentor level/caps.
  // Both checks are no-ops while the flags are off.
  const ent = await getUserEntitlements(seekerId);
  if (!ent.entitlements.canChat) {
    res.status(402).json({ error: "Choose a plan to connect with a mentor.", code: "PAYWALL", plan: ent.plan });
    return;
  }
  const policy = await matchingPolicyFor(ent.entitlements);
  if (policy.enforced) {
    const eligibility = (await loadMentorEligibility([mentorId])).get(mentorId)!;
    const reason = mentorIneligibleReason(eligibility, ent.entitlements, policy.config.payouts.caps);
    if (reason) {
      res.status(403).json({ error: "This mentor isn't available for your plan right now.", code: reason });
      return;
    }
  }

  const existing = await prisma.match.findUnique({
    where: { seekerId_mentorId: { seekerId, mentorId } },
    include: { conversation: true },
  });
  if (existing) {
    res.status(409).json({ error: "Match already exists.", match: existing });
    return;
  }

  let lifeEventId: string | undefined;
  if (lifeEventSlug) {
    const le = await prisma.lifeEvent.findUnique({ where: { slug: lifeEventSlug } });
    if (le) lifeEventId = le.id;
  }

  const match = await prisma.match.create({
    data: {
      seekerId,
      mentorId,
      lifeEventId,
      initiatorNote: note,
      conversation: { create: {} },
    },
    include: { conversation: true },
  });

  res.status(201).json(match);
}

export async function listMyMatches(req: AuthRequest, res: Response): Promise<void> {
  const userId = req.auth!.sub;
  const role = req.auth!.role;

  const matches = await prisma.match.findMany({
    where:
      role === "MENTOR"
        ? { mentorId: userId }
        : { seekerId: userId },
    include: {
      seeker: { select: { id: true, name: true, avatar: true } },
      mentor: {
        select: {
          id: true,
          name: true,
          avatar: true,
          mentorProfile: { select: { tagline: true, rating: true, isAvailable: true } },
        },
      },
      conversation: {
        select: {
          id: true,
          updatedAt: true,
          messages: {
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { content: true, type: true, createdAt: true, senderId: true },
          },
          _count: {
            select: {
              messages: { where: { senderId: { not: userId }, readAt: null } },
            },
          },
        },
      },
    },
    orderBy: { updatedAt: "desc" },
  });

  // Match only stores the lifeEventId scalar (no declared relation), so
  // resolve labels with a small batch lookup instead of a schema change.
  const lifeEventIds = [...new Set(matches.map((m: any) => m.lifeEventId).filter(Boolean))];
  const lifeEvents = lifeEventIds.length
    ? await prisma.lifeEvent.findMany({
        where: { id: { in: lifeEventIds as string[] } },
        select: { id: true, slug: true, label: true, emoji: true },
      })
    : [];
  const lifeEventById = new Map(lifeEvents.map((e: any) => [e.id, e]));

  const result = matches.map((match: any) => ({
    ...match,
    lifeEvent: match.lifeEventId ? lifeEventById.get(match.lifeEventId) ?? null : null,
  }));

  res.json(result);
}

export async function updateMatchStatus(req: AuthRequest, res: Response): Promise<void> {
  const { id } = req.params as { id: string };
  const parsed = statusSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const userId = req.auth!.sub;
  const match = await prisma.match.findUnique({ where: { id } });

  if (!match) {
    res.status(404).json({ error: "Match not found." });
    return;
  }

  if (match.seekerId !== userId && match.mentorId !== userId) {
    res.status(403).json({ error: "Not your match." });
    return;
  }

  const next = parsed.data.status;
  const changesFor = (current: NonNullable<typeof match>) => {
    const becomingActive = next === "ACTIVE" && current.status !== "ACTIVE";
    return {
      status: next,
      // Mentor-switch pro-rating and caps read these timestamps.
      ...(becomingActive && !current.activatedAt ? { activatedAt: new Date() } : {}),
      // Reopening clears the end date, otherwise earnings stop at the old end.
      ...(becomingActive && current.endedAt ? { endedAt: null } : {}),
      ...((next === "COMPLETED" || next === "DECLINED") && !current.endedAt ? { endedAt: new Date() } : {}),
    };
  };

  // Moving into ACTIVE takes a seat with the mentor, so it gets the same
  // level/caps check as creating a match (no-op while the flags are off).
  if (next === "ACTIVE" && match.status !== "ACTIVE") {
    const ent = await getUserEntitlements(match.seekerId);
    const policy = await matchingPolicyFor(ent.entitlements);
    if (policy.enforced) {
      // Check and activate under one per-mentor lock. Otherwise two matches
      // activated together can both see the last free seat and both take it.
      const result = await withRls(SYSTEM, async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`match-capacity:${match.mentorId}`}))`;
        const current = await tx.match.findUniqueOrThrow({ where: { id } });
        if (current.status !== "ACTIVE") {
          const eligibility = (await loadMentorEligibility([match.mentorId], tx)).get(match.mentorId)!;
          const reason = mentorIneligibleReason(eligibility, ent.entitlements, policy.config.payouts.caps);
          if (reason) return { reason, updated: null };
        }
        return { reason: null, updated: await tx.match.update({ where: { id }, data: changesFor(current) }) };
      });
      if (result.reason) {
        res.status(403).json({ error: "This mentor isn't available for this plan right now.", code: result.reason });
        return;
      }
      res.json(result.updated);
      return;
    }
  }

  res.json(await prisma.match.update({ where: { id }, data: changesFor(match) }));
}
