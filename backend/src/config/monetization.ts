/**
 * Single source of truth for every price, payout rate, cap and threshold.
 *
 * Nothing in controllers, services or UI may hard-code these numbers. At
 * runtime, `getMonetizationConfig()` (lib/platform-settings.ts) deep-merges
 * admin overrides stored in the `PlatformSetting` table (key "monetization")
 * on top of these defaults.
 *
 * All money is integer cents.
 */

export type PlanCode = "FIRST_STEPS" | "COMPANION" | "GUIDE" | "JOURNEY_PASS";

export interface PlanEntitlements {
  canChat: boolean;
  canBookLive: boolean;
  liveSessionsPerMonth: number;
  requiresCredentialedMentor: boolean;
  /** Minimum mentor ladder level this plan may be matched with (0-3). */
  minMentorLevel: number;
  canSwitchMentor: boolean;
  canStayAnonymous: boolean;
}

export type PriceInterval = "MONTH" | "YEAR" | "ONE_TIME";

export interface PriceOptionDefault {
  lookupKey: string;
  plan: PlanCode;
  amountCents: number;
  interval: PriceInterval;
  label: string;
  /** Days of access for one-time prices (Journey Pass, gifts). */
  durationDays?: number;
  /** Months granted (gifts). */
  months?: number;
  /** Shown in the choose-your-price picker. */
  pickable?: boolean;
  isDefault?: boolean;
  /** Purpose of the price — subscription checkout, gift purchase, or pass. */
  kind: "SUBSCRIPTION" | "GIFT" | "PASS";
}

export const MENTOR_LEVELS = {
  APPLICANT: 0,
  VERIFIED_PEER: 1,
  CERTIFIED: 2,
  CREDENTIALED_GUIDE: 3,
} as const;

export type MentorLevel = (typeof MENTOR_LEVELS)[keyof typeof MENTOR_LEVELS];

export const MENTOR_LEVEL_NAMES: Record<number, string> = {
  0: "Applicant",
  1: "Verified Peer",
  2: "Certified Alongside Mentor",
  3: "Credentialed Guide",
};

export const DEFAULT_MONETIZATION_CONFIG = {
  pricing: {
    currency: "usd",
    trialDays: 30,
    /**
     * Trial clock starts at max(user.createdAt, trialAnchorDate) so existing
     * free users get a fresh trial when pricing_v2 launches. ISO date or null.
     */
    trialAnchorDate: null as string | null,
    /** Companion "base" price — anything paid above it funds the pool. */
    companionBaseCents: 599,
    journeyPassPromptDay: 80,
    pauseMonthsAllowed: [1, 2],
    plans: {
      FIRST_STEPS: {
        name: "First Steps",
        description: "Free for 30 days, no card. Match within minutes and chat with a Verified Peer mentor.",
        entitlements: {
          canChat: true,
          canBookLive: false,
          liveSessionsPerMonth: 0,
          requiresCredentialedMentor: false,
          minMentorLevel: 1,
          canSwitchMentor: true,
          canStayAnonymous: true,
        },
      },
      COMPANION: {
        name: "Companion",
        description: "Unlimited async chat with a Certified mentor. Switch mentors anytime. Stay anonymous.",
        entitlements: {
          canChat: true,
          canBookLive: false,
          liveSessionsPerMonth: 0,
          requiresCredentialedMentor: false,
          minMentorLevel: 2,
          canSwitchMentor: true,
          canStayAnonymous: true,
        },
      },
      GUIDE: {
        name: "Guide",
        description: "Everything in Companion, plus a Credentialed Guide and 2 live 45-minute sessions a month.",
        entitlements: {
          canChat: true,
          canBookLive: true,
          liveSessionsPerMonth: 2,
          requiresCredentialedMentor: true,
          minMentorLevel: 3,
          canSwitchMentor: true,
          canStayAnonymous: true,
        },
      },
      JOURNEY_PASS: {
        name: "Journey Pass",
        description: "90 days of Companion for one hard season. One payment, no auto-renew.",
        entitlements: {
          canChat: true,
          canBookLive: false,
          liveSessionsPerMonth: 0,
          requiresCredentialedMentor: false,
          minMentorLevel: 2,
          canSwitchMentor: true,
          canStayAnonymous: true,
        },
      },
    } satisfies Record<PlanCode, { name: string; description: string; entitlements: PlanEntitlements }>,
    prices: [
      { lookupKey: "companion_monthly_399", plan: "COMPANION", amountCents: 399, interval: "MONTH", label: "$3.99 / month", pickable: true, kind: "SUBSCRIPTION" },
      { lookupKey: "companion_monthly_599", plan: "COMPANION", amountCents: 599, interval: "MONTH", label: "$5.99 / month", pickable: true, isDefault: true, kind: "SUBSCRIPTION" },
      { lookupKey: "companion_monthly_999", plan: "COMPANION", amountCents: 999, interval: "MONTH", label: "$9.99 / month", pickable: true, kind: "SUBSCRIPTION" },
      { lookupKey: "companion_yearly_5900", plan: "COMPANION", amountCents: 5900, interval: "YEAR", label: "$59 / year", kind: "SUBSCRIPTION" },
      { lookupKey: "guide_monthly_1999", plan: "GUIDE", amountCents: 1999, interval: "MONTH", label: "$19.99 / month", isDefault: true, kind: "SUBSCRIPTION" },
      { lookupKey: "journey_pass_3900", plan: "JOURNEY_PASS", amountCents: 3900, interval: "ONE_TIME", label: "$39 for 90 days", durationDays: 90, isDefault: true, kind: "PASS" },
      { lookupKey: "gift_companion_1m", plan: "COMPANION", amountCents: 599, interval: "ONE_TIME", label: "1 month gift", months: 1, kind: "GIFT" },
      { lookupKey: "gift_companion_3m", plan: "COMPANION", amountCents: 1797, interval: "ONE_TIME", label: "3 month gift", months: 3, kind: "GIFT" },
      { lookupKey: "gift_companion_6m", plan: "COMPANION", amountCents: 3594, interval: "ONE_TIME", label: "6 month gift", months: 6, kind: "GIFT" },
    ] as PriceOptionDefault[],
    /** The pre-existing $5.99 "Live Event Access" price, mapped to Companion with no billing change. */
    legacyPriceLookupKey: "companion_legacy_monthly_599",
    gift: { codeValidityDays: 365 },
    donation: { minCents: 100, maxCents: 50000 },
    scholarship: {
      /** Auto-approve while pool can fund it and fewer than this many were auto-approved this month. */
      autoApproveMonthlyCap: 25,
      monthsPerGrant: 1,
      maxReasonLength: 500,
    },
    graduateCreditCents: 1000,
  },

  payouts: {
    companionActiveMenteeCents: 250,
    guideActiveMenteeCents: 400,
    guideSessionCents: 3000,
    guideSessionMinMinutes: 30,
    sessionAutoConfirmHours: 48,
    retentionBonusCents: 500,
    retentionConsecutiveMonths: 3,
    qualityBonusPercent: 10,
    qualityMinRating: 4.7,
    qualityMinRatings: 5,
    /** Look-back for "zero substantiated incidents" when awarding the quality bonus. */
    qualityIncidentLookbackDays: 365,
    activeMinWeeks: 3,
    pendingDays: 30,
    minPayoutCents: 2500,
    payoutDayOfMonth: 5,
    caps: { companionMentees: 15, guideMentees: 8 },
    /** Payout as % of net revenue target, shown on the admin metrics page. */
    targetPayoutPercentOfNetRevenue: 50,
  },

  credentialing: {
    /** Level existing MENTOR users start at when credentialing_v2 launches. */
    grandfatherLevel: 0,
    quizPassPercent: 85,
    probationDays: 90,
    level2MinMentoringHours: 20,
    level2MinRating: 4.5,
    level2MinRatings: 5,
    supervisorReviewsRequired: 2,
    ratingWeeks: [2, 6, 12],
    credentialReminderDays: [60, 30, 7],
    recertificationMonths: 12,
    adverseActionWaitDays: 5,
    signedUrlTtlSeconds: 300,
    monthlyAuditSampleSize: 10,
    agreementVersion: "2026-11-placeholder",
    codeOfConductVersion: "2026-11-placeholder",
    acceptedCredentialTypes: [
      "STATE_CERTIFIED_PEER_SPECIALIST",
      "CERTIFIED_PEER_RECOVERY_SPECIALIST",
      "NATIONAL_PEER_SUPPORT_CERTIFICATION",
      "LCSW",
      "LPC",
      "LMFT",
      "OTHER_LICENSE",
    ],
  },
};

export type MonetizationConfig = typeof DEFAULT_MONETIZATION_CONFIG;

export const FEATURE_FLAGS = ["pricing_v2", "mentor_payouts", "credentialing_v2"] as const;
export type FeatureFlag = (typeof FEATURE_FLAGS)[number];

export const DISCLAIMER =
  "MyAlongside mentors offer peer support from lived experience. This is not a substitute for professional care. In crisis, call or text 988 or call 911.";
