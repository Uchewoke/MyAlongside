/**
 * Admin metrics for pricing v2 / payouts / credentialing. Counts and sums
 * only: no message content, no mentee identities.
 */

import { prisma } from "../../lib/prisma";
import { withRls, adminCtx } from "../../lib/rls";
import { getMonetizationConfig } from "../../lib/platform-settings";
import { monthKey, monthRange, monthsGiftedInMonth, poolBalanceCents } from "../billing/billing.service";
import { endedTrialSignupRange } from "../billing/entitlements";
import { previousMonth } from "../payouts/earnings.service";
import { MENTOR_LEVEL_NAMES } from "../../config/monetization";

export function monthlyCents(amountCents: number, interval: string): number {
  if (interval === "YEAR") return Math.round(amountCents / 12);
  if (interval === "MONTH") return amountCents;
  return 0;
}

export async function monetizationMetrics(adminId: string, now = new Date()) {
  const config = await getMonetizationConfig();
  const lastMonth = previousMonth(monthKey(now));
  const { start: lmStart, end: lmEnd } = monthRange(lastMonth);

  return withRls(adminCtx(adminId), async (tx) => {
    const live = await tx.subscription.findMany({
      where: { status: { in: ["ACTIVE", "PAST_DUE"] }, currentPeriodEnd: { gt: now } },
      include: { plan: { select: { code: true } }, priceOption: { select: { lookupKey: true, amountCents: true, interval: true, isLegacy: true } } },
    });

    const mrrByPlan: Record<string, number> = {};
    const activeByPlanAndSource: Record<string, Record<string, number>> = {};
    const chooseYourPriceMix: Record<string, number> = {};
    for (const s of live as any[]) {
      activeByPlanAndSource[s.plan.code] ??= {};
      activeByPlanAndSource[s.plan.code][s.source] = (activeByPlanAndSource[s.plan.code][s.source] ?? 0) + 1;
      if (s.source === "STRIPE" && s.priceOption) {
        mrrByPlan[s.plan.code] = (mrrByPlan[s.plan.code] ?? 0) + monthlyCents(s.priceOption.amountCents, s.priceOption.interval);
        if (s.plan.code === "COMPANION" && s.priceOption.interval === "MONTH") {
          const label = s.priceOption.isLegacy ? "legacy $5.99" : `$${(s.priceOption.amountCents / 100).toFixed(2)}`;
          chooseYourPriceMix[label] = (chooseYourPriceMix[label] ?? 0) + 1;
        }
      }
    }

    // Trial → paid: users whose 30-day trial ended in the last 30 days, and how many have ever paid.
    const signupRange = endedTrialSignupRange(config, now);
    const cohort = signupRange ? await tx.user.findMany({ where: { role: "SEEKER", createdAt: signupRange }, select: { id: true } }) : [];
    // After launch the cohort can be every existing user, so stay well under
    // Postgres's bind-parameter limit.
    let converted = 0;
    for (let i = 0; i < cohort.length; i += 5000) {
      const userIds = cohort.slice(i, i + 5000).map((u: any) => u.id);
      const paying = await tx.subscription.groupBy({ by: ["userId"], where: { userId: { in: userIds }, source: { in: ["STRIPE", "JOURNEY_PASS"] } } });
      converted += paying.length;
    }

    const levels = await tx.mentorCredentialProfile.groupBy({ by: ["level"], _count: { _all: true } });
    const mentorsByLevel = Object.fromEntries([0, 1, 2, 3].map((l) => [MENTOR_LEVEL_NAMES[l], (levels as any[]).find((x) => x.level === l)?._count._all ?? 0]));

    const activeMatches = await prisma.match.groupBy({ by: ["mentorId"], where: { status: "ACTIVE" }, _count: { _all: true } });
    const avgActiveMenteesPerMentor = activeMatches.length
      ? activeMatches.reduce((s: number, m: any) => s + m._count._all, 0) / activeMatches.length
      : 0;

    const [revenue, refunds, paid] = await Promise.all([
      tx.subscriptionPayment.aggregate({ where: { paidAt: { gte: lmStart, lt: lmEnd } }, _sum: { amountCents: true } }),
      tx.subscriptionPayment.aggregate({ where: { paidAt: { gte: lmStart, lt: lmEnd }, status: { not: "PAID" } }, _sum: { amountCents: true } }),
      tx.earningEvent.aggregate({ where: { periodMonth: lastMonth, status: { not: "REVERSED" } }, _sum: { amountCents: true } }),
    ]);
    const netRevenue = (revenue._sum.amountCents ?? 0) - (refunds._sum.amountCents ?? 0);
    const mentorEarnings = paid._sum.amountCents ?? 0;

    const { start: thisStart } = monthRange(monthKey(now));
    const [pool, giftedThisMonth, giftedAll, pendingScholarships] = await Promise.all([
      poolBalanceCents(tx),
      monthsGiftedInMonth(tx, now),
      tx.scholarshipPoolEntry.aggregate({ where: { type: "SCHOLARSHIP_GRANT" }, _sum: { months: true } }),
      tx.scholarshipRequest.count({ where: { status: "PENDING" } }),
    ]);

    return {
      generatedAt: now.toISOString(),
      mrrCents: Object.values(mrrByPlan).reduce((a, b) => a + b, 0),
      mrrByPlanCents: mrrByPlan,
      activeByPlanAndSource,
      chooseYourPriceMix,
      trialToPaid: { cohortSize: cohort.length, converted, rate: cohort.length ? converted / cohort.length : null },
      scholarships: { poolBalanceCents: pool, monthsGiftedThisMonth: giftedThisMonth, monthsGiftedAllTime: giftedAll._sum.months ?? 0, pending: pendingScholarships, since: thisStart.toISOString() },
      mentorsByLevel,
      avgActiveMenteesPerMentor: Math.round(avgActiveMenteesPerMentor * 10) / 10,
      payoutShare: {
        periodMonth: lastMonth,
        netRevenueCents: netRevenue,
        mentorEarningsCents: mentorEarnings,
        percent: netRevenue > 0 ? Math.round((mentorEarnings / netRevenue) * 1000) / 10 : null,
        targetPercent: config.payouts.targetPayoutPercentOfNetRevenue,
      },
    };
  });
}
