-- CreateEnum
CREATE TYPE "PlanCode" AS ENUM ('FIRST_STEPS', 'COMPANION', 'GUIDE', 'JOURNEY_PASS');

-- CreateEnum
CREATE TYPE "PriceInterval" AS ENUM ('MONTH', 'YEAR', 'ONE_TIME');

-- CreateEnum
CREATE TYPE "PriceKind" AS ENUM ('SUBSCRIPTION', 'GIFT', 'PASS');

-- CreateEnum
CREATE TYPE "PlanSubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'PAUSED', 'CANCELED', 'EXPIRED', 'INCOMPLETE');

-- CreateEnum
CREATE TYPE "SubscriptionSource" AS ENUM ('STRIPE', 'JOURNEY_PASS', 'GIFT', 'SPONSOR', 'SCHOLARSHIP');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PAID', 'REFUNDED', 'DISPUTED');

-- CreateEnum
CREATE TYPE "GiftCodeStatus" AS ENUM ('PENDING_PAYMENT', 'ISSUED', 'REDEEMED', 'REFUNDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "PoolEntryType" AS ENUM ('PRICE_SURPLUS', 'DONATION', 'MENTOR_DONATION', 'SCHOLARSHIP_GRANT', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "ScholarshipStatus" AS ENUM ('PENDING', 'APPROVED', 'DENIED');

-- CreateEnum
CREATE TYPE "CreditSource" AS ENUM ('GRADUATE_CREDIT', 'ADMIN');

-- CreateEnum
CREATE TYPE "LiveSessionMode" AS ENUM ('VIDEO', 'VOICE');

-- CreateEnum
CREATE TYPE "LiveSessionStatus" AS ENUM ('BOOKED', 'COMPLETED', 'CANCELED', 'NO_SHOW_MENTEE', 'NO_SHOW_MENTOR', 'DISPUTED');

-- CreateEnum
CREATE TYPE "CredentialStepStatus" AS ENUM ('NOT_STARTED', 'PENDING', 'PASSED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "BackgroundCheckStatus" AS ENUM ('CONSENT_PENDING', 'PENDING', 'CLEAR', 'CONSIDER', 'PRE_ADVERSE_SENT', 'ADVERSE_FINAL', 'CANCELED');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING', 'VERIFIED', 'FAILED', 'CANCELED');

-- CreateEnum
CREATE TYPE "ExternalCredentialStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "TrainingTier" AS ENUM ('CORE', 'ADVANCED', 'LIVE');

-- CreateEnum
CREATE TYPE "IncidentStatus" AS ENUM ('REPORTED', 'UNDER_REVIEW', 'SUBSTANTIATED', 'UNSUBSTANTIATED');

-- CreateEnum
CREATE TYPE "EarningType" AS ENUM ('COMPANION_ACTIVE', 'GUIDE_ACTIVE', 'GUIDE_SESSION', 'RETENTION_BONUS', 'QUALITY_BONUS', 'ADJUSTMENT', 'CLAWBACK');

-- CreateEnum
CREATE TYPE "EarningStatus" AS ENUM ('PENDING', 'AVAILABLE', 'PAID', 'REVERSED');

-- CreateEnum
CREATE TYPE "PayoutBatchStatus" AS ENUM ('DRAFT', 'APPROVED', 'EXECUTING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('PENDING', 'PAID', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "graduateCreditGrantedAt" TIMESTAMP(3),
ADD COLUMN     "journeyCompletedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "endedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PlatformSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "ProcessedWebhookEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Plan" (
    "id" TEXT NOT NULL,
    "code" "PlanCode" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "entitlements" JSONB NOT NULL,
    "stripeProductId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceOption" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "lookupKey" TEXT NOT NULL,
    "kind" "PriceKind" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "interval" "PriceInterval" NOT NULL,
    "label" TEXT NOT NULL,
    "durationDays" INTEGER,
    "months" INTEGER,
    "pickable" BOOLEAN NOT NULL DEFAULT false,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isLegacy" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "stripePriceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PriceOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "priceOptionId" TEXT,
    "status" "PlanSubscriptionStatus" NOT NULL,
    "source" "SubscriptionSource" NOT NULL,
    "stripeSubscriptionId" TEXT,
    "stripeCheckoutId" TEXT,
    "currentPeriodStart" TIMESTAMP(3) NOT NULL,
    "currentPeriodEnd" TIMESTAMP(3) NOT NULL,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "pausedUntil" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "giftCodeId" TEXT,
    "sponsorRedemptionId" TEXT,
    "scholarshipRequestId" TEXT,
    "giftPurchaserUserId" TEXT,
    "liveSessionsUsed" INTEGER NOT NULL DEFAULT 0,
    "allowancePeriodStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renewalPromptSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Subscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubscriptionPayment" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stripeInvoiceId" TEXT,
    "stripeChargeId" TEXT,
    "stripePaymentIntentId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "surplusCents" INTEGER NOT NULL DEFAULT 0,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PAID',
    "paidAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "refundedAt" TIMESTAMP(3),

    CONSTRAINT "SubscriptionPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GiftCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT,
    "codeCiphertext" TEXT,
    "codeHint" TEXT,
    "purchaserUserId" TEXT NOT NULL,
    "recipientEmail" TEXT,
    "months" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "GiftCodeStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "stripeCheckoutId" TEXT,
    "stripePaymentIntentId" TEXT,
    "redeemedByUserId" TEXT,
    "redeemedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GiftCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sponsor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "contactEmail" TEXT,
    "reportTokenHash" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Sponsor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsorCode" (
    "id" TEXT NOT NULL,
    "sponsorId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "planCode" "PlanCode" NOT NULL,
    "monthsGranted" INTEGER NOT NULL,
    "seatCount" INTEGER NOT NULL,
    "seatsUsed" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SponsorCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SponsorRedemption" (
    "id" TEXT NOT NULL,
    "sponsorCodeId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SponsorRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScholarshipPoolEntry" (
    "id" TEXT NOT NULL,
    "type" "PoolEntryType" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "months" INTEGER NOT NULL DEFAULT 0,
    "sourceUserId" TEXT,
    "paymentId" TEXT,
    "earningEventId" TEXT,
    "scholarshipRequestId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScholarshipPoolEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScholarshipRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "ScholarshipStatus" NOT NULL DEFAULT 'PENDING',
    "autoApproved" BOOLEAN NOT NULL DEFAULT false,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScholarshipRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountCredit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "source" "CreditSource" NOT NULL,
    "reason" TEXT NOT NULL,
    "stripeBalanceTxnId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountCredit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MentorAvailability" (
    "id" TEXT NOT NULL,
    "mentorId" TEXT NOT NULL,
    "weekday" INTEGER NOT NULL,
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "timezone" TEXT NOT NULL,

    CONSTRAINT "MentorAvailability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LiveSession" (
    "id" TEXT NOT NULL,
    "menteeId" TEXT NOT NULL,
    "mentorId" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "matchId" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER NOT NULL DEFAULT 45,
    "mode" "LiveSessionMode" NOT NULL,
    "status" "LiveSessionStatus" NOT NULL DEFAULT 'BOOKED',
    "meetingUrl" TEXT,
    "actualMinutes" INTEGER,
    "mentorConfirmedAt" TIMESTAMP(3),
    "menteeConfirmedAt" TIMESTAMP(3),
    "autoConfirmAt" TIMESTAMP(3),
    "disputedAt" TIMESTAMP(3),
    "disputeReason" TEXT,
    "canceledAt" TIMESTAMP(3),
    "canceledById" TEXT,
    "countsAgainstAllowance" BOOLEAN NOT NULL DEFAULT true,
    "reminder24hSentAt" TIMESTAMP(3),
    "reminder1hSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MentorCredentialProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "level" INTEGER NOT NULL DEFAULT 0,
    "levelGrantedAt" TIMESTAMP(3),
    "levelGrantedById" TEXT,
    "probationStartedAt" TIMESTAMP(3),
    "mentoringMinutes" INTEGER NOT NULL DEFAULT 0,
    "recertDueAt" TIMESTAMP(3),
    "matchingPaused" BOOLEAN NOT NULL DEFAULT false,
    "payoutsPaused" BOOLEAN NOT NULL DEFAULT false,
    "applicationStatement" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MentorCredentialProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CredentialStep" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "status" "CredentialStepStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "reviewerId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "vendorRef" TEXT,
    "notes" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CredentialStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BackgroundCheck" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "vendorCandidateId" TEXT,
    "vendorReportId" TEXT,
    "status" "BackgroundCheckStatus" NOT NULL DEFAULT 'CONSENT_PENDING',
    "disclosureVersion" TEXT,
    "disclosureAcceptedAt" TIMESTAMP(3),
    "consentAcceptedAt" TIMESTAMP(3),
    "consentIp" TEXT,
    "preAdverseSentAt" TIMESTAMP(3),
    "adverseFinalAt" TIMESTAMP(3),
    "isRecheck" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BackgroundCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdentityVerification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "vendorSessionId" TEXT NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdentityVerification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgreementSignature" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agreementKey" TEXT NOT NULL,
    "agreementVersion" TEXT NOT NULL,
    "signedName" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "signedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementSignature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExternalCredential" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "credentialType" TEXT NOT NULL,
    "issuingBody" TEXT NOT NULL,
    "credentialNumberEnc" TEXT NOT NULL,
    "state" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "documentKey" TEXT,
    "documentContentType" TEXT,
    "status" "ExternalCredentialStatus" NOT NULL DEFAULT 'PENDING',
    "checklist" JSONB NOT NULL DEFAULT '{}',
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "remindersSent" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingModule" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "tier" "TrainingTier" NOT NULL,
    "lifeEventSlug" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "lessons" JSONB NOT NULL,
    "quiz" JSONB NOT NULL,
    "passPercent" INTEGER NOT NULL DEFAULT 85,
    "version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TrainingModule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrainingCompletion" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "moduleId" TEXT NOT NULL,
    "moduleVersion" INTEGER NOT NULL,
    "scorePercent" INTEGER NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "completedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrainingCompletion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MentorRating" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "menteeId" TEXT NOT NULL,
    "mentorId" TEXT NOT NULL,
    "week" INTEGER NOT NULL,
    "score" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MentorRating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SafetyIncident" (
    "id" TEXT NOT NULL,
    "mentorId" TEXT NOT NULL,
    "reporterId" TEXT,
    "matchId" TEXT,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "IncidentStatus" NOT NULL DEFAULT 'REPORTED',
    "triageNotes" TEXT,
    "reviewerId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SafetyIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationAudit" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "mentorId" TEXT NOT NULL,
    "selectionReason" TEXT NOT NULL,
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "flagReason" TEXT,
    "reviewerId" TEXT,
    "outcome" TEXT,
    "notes" TEXT,
    "periodMonth" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),

    CONSTRAINT "ConversationAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MentorPayoutAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stripeAccountId" TEXT NOT NULL,
    "chargesEnabled" BOOLEAN NOT NULL DEFAULT false,
    "payoutsEnabled" BOOLEAN NOT NULL DEFAULT false,
    "detailsSubmitted" BOOLEAN NOT NULL DEFAULT false,
    "taxInfoComplete" BOOLEAN NOT NULL DEFAULT false,
    "payoutEligible" BOOLEAN NOT NULL DEFAULT false,
    "donateToPool" BOOLEAN NOT NULL DEFAULT false,
    "donatePercent" INTEGER NOT NULL DEFAULT 100,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MentorPayoutAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EarningEvent" (
    "id" TEXT NOT NULL,
    "mentorId" TEXT NOT NULL,
    "type" "EarningType" NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "status" "EarningStatus" NOT NULL DEFAULT 'PENDING',
    "periodMonth" TEXT NOT NULL,
    "menteeId" TEXT,
    "menteeAlias" TEXT,
    "subscriptionId" TEXT,
    "liveSessionId" TEXT,
    "paymentId" TEXT,
    "reversesEventId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL,
    "payoutId" TEXT,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EarningEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayoutBatch" (
    "id" TEXT NOT NULL,
    "periodMonth" TEXT NOT NULL,
    "status" "PayoutBatchStatus" NOT NULL DEFAULT 'DRAFT',
    "totalCents" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payout" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "mentorId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "donatedCents" INTEGER NOT NULL DEFAULT 0,
    "stripeTransferId" TEXT,
    "status" "PayoutStatus" NOT NULL DEFAULT 'PENDING',
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Plan_code_key" ON "Plan"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Plan_stripeProductId_key" ON "Plan"("stripeProductId");

-- CreateIndex
CREATE UNIQUE INDEX "PriceOption_lookupKey_key" ON "PriceOption"("lookupKey");

-- CreateIndex
CREATE UNIQUE INDEX "PriceOption_stripePriceId_key" ON "PriceOption"("stripePriceId");

-- CreateIndex
CREATE INDEX "PriceOption_planId_active_idx" ON "PriceOption"("planId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_stripeSubscriptionId_key" ON "Subscription"("stripeSubscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_stripeCheckoutId_key" ON "Subscription"("stripeCheckoutId");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_giftCodeId_key" ON "Subscription"("giftCodeId");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_sponsorRedemptionId_key" ON "Subscription"("sponsorRedemptionId");

-- CreateIndex
CREATE UNIQUE INDEX "Subscription_scholarshipRequestId_key" ON "Subscription"("scholarshipRequestId");

-- CreateIndex
CREATE INDEX "Subscription_userId_status_idx" ON "Subscription"("userId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPayment_stripeInvoiceId_key" ON "SubscriptionPayment"("stripeInvoiceId");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPayment_stripeChargeId_key" ON "SubscriptionPayment"("stripeChargeId");

-- CreateIndex
CREATE UNIQUE INDEX "SubscriptionPayment_stripePaymentIntentId_key" ON "SubscriptionPayment"("stripePaymentIntentId");

-- CreateIndex
CREATE INDEX "SubscriptionPayment_subscriptionId_idx" ON "SubscriptionPayment"("subscriptionId");

-- CreateIndex
CREATE INDEX "SubscriptionPayment_userId_idx" ON "SubscriptionPayment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCode_codeHash_key" ON "GiftCode"("codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCode_stripeCheckoutId_key" ON "GiftCode"("stripeCheckoutId");

-- CreateIndex
CREATE UNIQUE INDEX "GiftCode_stripePaymentIntentId_key" ON "GiftCode"("stripePaymentIntentId");

-- CreateIndex
CREATE INDEX "GiftCode_purchaserUserId_idx" ON "GiftCode"("purchaserUserId");

-- CreateIndex
CREATE UNIQUE INDEX "Sponsor_reportTokenHash_key" ON "Sponsor"("reportTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorCode_code_key" ON "SponsorCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "SponsorRedemption_sponsorCodeId_userId_key" ON "SponsorRedemption"("sponsorCodeId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ScholarshipPoolEntry_idempotencyKey_key" ON "ScholarshipPoolEntry"("idempotencyKey");

-- CreateIndex
CREATE INDEX "ScholarshipPoolEntry_type_createdAt_idx" ON "ScholarshipPoolEntry"("type", "createdAt");

-- CreateIndex
CREATE INDEX "ScholarshipRequest_status_idx" ON "ScholarshipRequest"("status");

-- CreateIndex
CREATE INDEX "ScholarshipRequest_userId_idx" ON "ScholarshipRequest"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountCredit_stripeBalanceTxnId_key" ON "AccountCredit"("stripeBalanceTxnId");

-- CreateIndex
CREATE INDEX "AccountCredit_userId_idx" ON "AccountCredit"("userId");

-- CreateIndex
CREATE INDEX "MentorAvailability_mentorId_idx" ON "MentorAvailability"("mentorId");

-- CreateIndex
CREATE INDEX "LiveSession_mentorId_startsAt_idx" ON "LiveSession"("mentorId", "startsAt");

-- CreateIndex
CREATE INDEX "LiveSession_menteeId_startsAt_idx" ON "LiveSession"("menteeId", "startsAt");

-- CreateIndex
CREATE INDEX "LiveSession_status_autoConfirmAt_idx" ON "LiveSession"("status", "autoConfirmAt");

-- CreateIndex
CREATE UNIQUE INDEX "MentorCredentialProfile_userId_key" ON "MentorCredentialProfile"("userId");

-- CreateIndex
CREATE INDEX "CredentialStep_key_status_idx" ON "CredentialStep"("key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CredentialStep_userId_key_key" ON "CredentialStep"("userId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "BackgroundCheck_vendorReportId_key" ON "BackgroundCheck"("vendorReportId");

-- CreateIndex
CREATE INDEX "BackgroundCheck_userId_idx" ON "BackgroundCheck"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "IdentityVerification_vendorSessionId_key" ON "IdentityVerification"("vendorSessionId");

-- CreateIndex
CREATE INDEX "IdentityVerification_userId_idx" ON "IdentityVerification"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementSignature_userId_agreementKey_agreementVersion_key" ON "AgreementSignature"("userId", "agreementKey", "agreementVersion");

-- CreateIndex
CREATE INDEX "ExternalCredential_userId_idx" ON "ExternalCredential"("userId");

-- CreateIndex
CREATE INDEX "ExternalCredential_status_expiresAt_idx" ON "ExternalCredential"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingModule_key_key" ON "TrainingModule"("key");

-- CreateIndex
CREATE UNIQUE INDEX "TrainingCompletion_userId_moduleId_key" ON "TrainingCompletion"("userId", "moduleId");

-- CreateIndex
CREATE INDEX "MentorRating_mentorId_createdAt_idx" ON "MentorRating"("mentorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MentorRating_matchId_week_key" ON "MentorRating"("matchId", "week");

-- CreateIndex
CREATE INDEX "SafetyIncident_mentorId_status_idx" ON "SafetyIncident"("mentorId", "status");

-- CreateIndex
CREATE INDEX "ConversationAudit_mentorId_idx" ON "ConversationAudit"("mentorId");

-- CreateIndex
CREATE INDEX "ConversationAudit_flagged_idx" ON "ConversationAudit"("flagged");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationAudit_conversationId_periodMonth_key" ON "ConversationAudit"("conversationId", "periodMonth");

-- CreateIndex
CREATE UNIQUE INDEX "MentorPayoutAccount_userId_key" ON "MentorPayoutAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "MentorPayoutAccount_stripeAccountId_key" ON "MentorPayoutAccount"("stripeAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "EarningEvent_idempotencyKey_key" ON "EarningEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "EarningEvent_mentorId_status_idx" ON "EarningEvent"("mentorId", "status");

-- CreateIndex
CREATE INDEX "EarningEvent_paymentId_idx" ON "EarningEvent"("paymentId");

-- CreateIndex
CREATE INDEX "EarningEvent_periodMonth_idx" ON "EarningEvent"("periodMonth");

-- CreateIndex
CREATE INDEX "PayoutBatch_periodMonth_idx" ON "PayoutBatch"("periodMonth");

-- CreateIndex
CREATE UNIQUE INDEX "Payout_stripeTransferId_key" ON "Payout"("stripeTransferId");

-- CreateIndex
CREATE INDEX "Payout_mentorId_idx" ON "Payout"("mentorId");

-- CreateIndex
CREATE UNIQUE INDEX "Payout_batchId_mentorId_key" ON "Payout"("batchId", "mentorId");

-- AddForeignKey
ALTER TABLE "PriceOption" ADD CONSTRAINT "PriceOption_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_priceOptionId_fkey" FOREIGN KEY ("priceOptionId") REFERENCES "PriceOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubscriptionPayment" ADD CONSTRAINT "SubscriptionPayment_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "Subscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorCode" ADD CONSTRAINT "SponsorCode_sponsorId_fkey" FOREIGN KEY ("sponsorId") REFERENCES "Sponsor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SponsorRedemption" ADD CONSTRAINT "SponsorRedemption_sponsorCodeId_fkey" FOREIGN KEY ("sponsorCodeId") REFERENCES "SponsorCode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingCompletion" ADD CONSTRAINT "TrainingCompletion_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "TrainingModule"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EarningEvent" ADD CONSTRAINT "EarningEvent_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "Payout"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PayoutBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ══════════════════════════════════════════════════════════════════════════════
-- Row Level Security for every table added in this migration.
--
-- The app sets two transaction-local settings via withRls() (src/lib/rls.ts):
--   app.role    = 'ADMIN' | 'SYSTEM' | 'MENTOR' | 'SEEKER'
--   app.user_id = the acting user id ('' for SYSTEM)
-- set_config(..., true) is transaction-scoped, so it is safe behind Neon's
-- PgBouncer transaction pooling and can never leak to another request.
--
-- FORCE makes the policies apply to the table owner too. The app's DB role
-- must NOT have BYPASSRLS (see docs/monetization/LAUNCH.md).
--
-- Model: users may only READ their own rows. Every write goes through
-- server code that has already authorized the action and runs as SYSTEM or
-- ADMIN — a user context can never insert/update/delete these tables.
-- ══════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION app_role() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('app.role', true), ''), 'NONE') $$;

CREATE OR REPLACE FUNCTION app_user_id() RETURNS text
  LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '') $$;

CREATE OR REPLACE FUNCTION app_is_privileged() RETURNS boolean
  LANGUAGE sql STABLE AS $$ SELECT app_role() IN ('ADMIN', 'SYSTEM') $$;

DO $rls$
DECLARE
  t text;
  privileged_only text[] := ARRAY[
    'PlatformSetting', 'ProcessedWebhookEvent', 'Sponsor', 'SponsorCode',
    'SponsorRedemption', 'ScholarshipPoolEntry', 'PayoutBatch',
    'SafetyIncident', 'ConversationAudit'
  ];
  public_read text[] := ARRAY['Plan', 'PriceOption', 'TrainingModule'];
  owner_by_user_id text[] := ARRAY[
    'Subscription', 'SubscriptionPayment', 'ScholarshipRequest', 'AccountCredit',
    'MentorCredentialProfile', 'CredentialStep', 'BackgroundCheck',
    'IdentityVerification', 'AgreementSignature', 'ExternalCredential',
    'TrainingCompletion', 'MentorPayoutAccount'
  ];
  owner_by_mentor_id text[] := ARRAY['EarningEvent', 'Payout'];
  all_tables text[];
BEGIN
  all_tables := privileged_only || public_read || owner_by_user_id || owner_by_mentor_id
    || ARRAY['GiftCode', 'LiveSession', 'MentorAvailability', 'MentorRating'];

  FOREACH t IN ARRAY all_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- Writes (and reads) for ADMIN / SYSTEM contexts only.
    EXECUTE format(
      'CREATE POLICY privileged_all ON %I FOR ALL USING (app_is_privileged()) WITH CHECK (app_is_privileged())', t);
  END LOOP;

  FOREACH t IN ARRAY public_read LOOP
    EXECUTE format('CREATE POLICY public_read ON %I FOR SELECT USING (true)', t);
  END LOOP;

  FOREACH t IN ARRAY owner_by_user_id LOOP
    EXECUTE format('CREATE POLICY owner_read ON %I FOR SELECT USING ("userId" = app_user_id())', t);
  END LOOP;

  FOREACH t IN ARRAY owner_by_mentor_id LOOP
    EXECUTE format('CREATE POLICY owner_read ON %I FOR SELECT USING ("mentorId" = app_user_id())', t);
  END LOOP;
END
$rls$;

-- Gift codes: the purchaser (to re-view the code) and the redeemer.
CREATE POLICY owner_read ON "GiftCode" FOR SELECT
  USING ("purchaserUserId" = app_user_id() OR "redeemedByUserId" = app_user_id());

-- Live sessions: either participant.
CREATE POLICY participant_read ON "LiveSession" FOR SELECT
  USING ("menteeId" = app_user_id() OR "mentorId" = app_user_id());

-- Availability: any signed-in user may read (needed to book); writes are privileged.
CREATE POLICY signed_in_read ON "MentorAvailability" FOR SELECT
  USING (app_user_id() IS NOT NULL);

-- Ratings: the mentee who wrote them. Mentors only ever see aggregates
-- computed server-side, so a comment can never be traced back to a mentee.
CREATE POLICY owner_read ON "MentorRating" FOR SELECT
  USING ("menteeId" = app_user_id());

-- AuditLog is append-only for the app: block UPDATE/DELETE at the database.
CREATE OR REPLACE FUNCTION audit_log_append_only() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END
$$;

DROP TRIGGER IF EXISTS audit_log_no_update_delete ON "AuditLog";
CREATE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();

-- Ledger tables are append-only too (corrections are new rows).
DROP TRIGGER IF EXISTS pool_ledger_no_update_delete ON "ScholarshipPoolEntry";
CREATE TRIGGER pool_ledger_no_update_delete
  BEFORE UPDATE OR DELETE ON "ScholarshipPoolEntry"
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
