import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { AuthRequest } from "../middleware/auth.middleware";
import { rankMentors } from "../lib/mentor-ranking";
import { getUserEntitlements } from "../services/billing/entitlements";
import { filterEligibleMentorIds, matchingPolicyFor } from "../services/matching/eligibility";
import { publicCredentialsFor } from "../services/credentialing/credentialing.service";

const listSchema = z.object({
  lifeEvent: z.string().optional(),
  availability: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const rankedSearchSchema = z.object({
  q: z.string().trim().max(300).optional(),
  lifeEvents: z.string().optional(),
  availability: z.enum(["AVAILABLE", "ANY"]).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(12),
});

export async function listMentors(req: Request, res: Response): Promise<void> {
  const parsed = listSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const { lifeEvent, availability, page, limit } = parsed.data;

  const where = {
    role: "MENTOR" as const,
    isBanned: false,
    ...(availability !== undefined
      ? { mentorProfile: { isAvailable: availability === "true" } }
      : {}),
    ...(lifeEvent
      ? {
          userLifeEvents: {
            some: { lifeEvent: { slug: lifeEvent } },
          },
        }
      : {}),
  };

  // pricing_v2 + credentialing_v2: seekers only see mentors their plan can match.
  const eligibleIds = await eligibleMentorIdsForSeeker(req as AuthRequest, where);
  if (eligibleIds) (where as Record<string, unknown>).id = { in: eligibleIds };

  const [mentors, total] = await Promise.all([
    prisma.user.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        name: true,
        avatar: true,
        location: true,
        languages: true,
        isVerified: true,
        mentorProfile: true,
        userLifeEvents: {
          select: {
            status: true,
            lifeEvent: { select: { slug: true, label: true, emoji: true } },
          },
        },
      },
      orderBy: { mentorProfile: { rating: "desc" } },
    }),
    prisma.user.count({ where }),
  ]);

  const creds = await publicCredentialsFor(mentors.map((m: any) => m.id));
  res.json({ mentors: mentors.map((m: any) => ({ ...m, credential: creds.get(m.id) ?? null })), total, page, pages: Math.ceil(total / limit) });
}

export async function getMentor(req: Request, res: Response): Promise<void> {
  const { id } = req.params as { id: string };

  const mentor = await prisma.user.findFirst({
    where: { id, role: "MENTOR", isBanned: false },
    select: {
      id: true,
      name: true,
      avatar: true,
      bio: true,
      location: true,
      languages: true,
      isVerified: true,
      createdAt: true,
      mentorProfile: true,
      userLifeEvents: {
        select: {
          status: true,
          lifeEvent: { select: { slug: true, label: true, emoji: true, description: true } },
        },
      },
    },
  });

  if (!mentor) {
    res.status(404).json({ error: "Mentor not found." });
    return;
  }

  const creds = await publicCredentialsFor([mentor.id]);
  res.json({ ...mentor, credential: creds.get(mentor.id) ?? null });
}

export async function rankedMentorSearch(req: AuthRequest, res: Response): Promise<void> {
  const parsed = rankedSearchSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }

  const seekerId = req.auth!.sub;
  const { q, lifeEvents, availability, limit } = parsed.data;
  const selectedLifeEvents = lifeEvents
    ? lifeEvents
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean)
    : [];

  const [seeker, mentors] = await Promise.all([
    prisma.user.findUnique({
      where: { id: seekerId },
      select: {
        bio: true,
        languages: true,
        userLifeEvents: { select: { lifeEvent: { select: { slug: true } } } },
      },
    }),
    prisma.user.findMany({
      where: { role: "MENTOR", isBanned: false },
      select: {
        id: true,
        name: true,
        avatar: true,
        bio: true,
        location: true,
        languages: true,
        isVerified: true,
        mentorProfile: {
          select: {
            tagline: true,
            yearsExperience: true,
            isAvailable: true,
            rating: true,
            reviewCount: true,
          },
        },
        userLifeEvents: {
          select: {
            status: true,
            lifeEvent: { select: { slug: true, label: true, description: true } },
          },
        },
      },
    }),
  ]);

  const eligibleIds = await eligibleMentorIdsForSeeker(req, { role: "MENTOR", isBanned: false });
  if (eligibleIds) {
    const allowed = new Set(eligibleIds);
    mentors.splice(0, mentors.length, ...mentors.filter((m: any) => allowed.has(m.id)));
  }

  if (!seeker) {
    res.status(404).json({ error: "Seeker profile not found." });
    return;
  }

  const ranked = rankMentors({
    seeker: {
      bio: seeker.bio,
      languages: seeker.languages,
      lifeEvents: seeker.userLifeEvents.map((entry: any) => entry.lifeEvent.slug),
    },
    mentors: mentors.map((mentor: any) => ({
      id: mentor.id,
      name: mentor.name,
      avatar: mentor.avatar,
      bio: mentor.bio,
      location: mentor.location,
      languages: mentor.languages,
      isVerified: mentor.isVerified,
      tagline: mentor.mentorProfile?.tagline,
      rating: mentor.mentorProfile?.rating,
      reviewCount: mentor.mentorProfile?.reviewCount,
      yearsExperience: mentor.mentorProfile?.yearsExperience,
      isAvailable: mentor.mentorProfile?.isAvailable ?? false,
      lifeEvents: mentor.userLifeEvents.map((entry: any) => ({
        slug: entry.lifeEvent.slug,
        label: entry.lifeEvent.label,
        status: entry.status,
        description: entry.lifeEvent.description,
      })),
    })),
    query: q,
    selectedLifeEvents,
    onlyAvailable: availability === "AVAILABLE",
    limit,
  });

  res.json({
    query: q ?? "",
    filters: { selectedLifeEvents, availability: availability ?? "ANY" },
    interpretation: ranked.interpretation,
    mentors: await withCredentials(ranked.mentors),
  });
}

/**
 * Mentor ids a seeker's plan may match with, or null when no filtering
 * applies (flags off, or the caller is not a seeker).
 */
async function eligibleMentorIdsForSeeker(req: AuthRequest, where: object): Promise<string[] | null> {
  if (!req.auth || req.auth.role !== "SEEKER") return null;
  const ent = await getUserEntitlements(req.auth.sub);
  const policy = await matchingPolicyFor(ent.entitlements);
  if (!policy.enforced) return null;
  const candidates = await prisma.user.findMany({ where: where as any, select: { id: true } });
  const allowed = await filterEligibleMentorIds(policy, candidates.map((c: { id: string }) => c.id));
  return [...allowed];
}

async function withCredentials<T extends { id: string }>(mentors: T[]): Promise<(T & { credential: unknown })[]> {
  const creds = await publicCredentialsFor(mentors.map((m) => m.id));
  return mentors.map((m) => ({ ...m, credential: creds.get(m.id) ?? null }));
}
