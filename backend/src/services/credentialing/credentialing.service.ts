/**
 * Mentor credentialing workflows (credentialing_v2).
 *
 * Application → automated checks (ID, background) → interview → admin review
 * queue → level grant. Every step is a CredentialStep with status, reviewer
 * and timestamp; every change is audited in the same transaction.
 */

import type Stripe from "stripe";
import { prisma } from "../../lib/prisma";
import { withRls, SYSTEM, adminCtx, type Tx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";
import { getMonetizationConfig, isFeatureEnabled } from "../../lib/platform-settings";
import { encryptField, decryptField } from "../../lib/secure-crypto";
import { getDocumentStorage, newDocumentKey, ALLOWED_DOCUMENT_TYPES, MAX_DOCUMENT_BYTES } from "../../lib/document-storage";
import { MENTOR_LEVEL_NAMES, type MonetizationConfig } from "../../config/monetization";
import { FRONTEND_URL } from "../../lib/stripe";
import { sendNotificationEmail } from "../email.service";
import { registerStripeHandler } from "../billing/stripe-webhooks";
import { maybeGrantGraduateCredit, addMonths } from "../billing/billing.service";
import { evaluateLadder, rollingRating, type LadderSnapshot, type StepKey, type StepStatus } from "./ladder";
import { AGREEMENTS, gradeQuiz, publicQuiz, type QuizQuestion } from "./training-content";
import { getBackgroundCheckProvider, getIdentityProvider, isManualBackgroundCheck, type BackgroundWebhookEvent } from "./providers";

export class CredentialError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// ── Profile & steps ───────────────────────────────────────────────────────────

export async function ensureProfile(tx: Tx, userId: string) {
  const existing = await tx.mentorCredentialProfile.findUnique({ where: { userId } });
  if (existing) return existing;
  const config = await getMonetizationConfig();
  return tx.mentorCredentialProfile.create({ data: { userId, level: config.credentialing.grandfatherLevel } });
}

export async function setStep(
  tx: Tx,
  userId: string,
  key: StepKey,
  status: StepStatus,
  opts: { reviewerId?: string | null; notes?: string | null; vendorRef?: string | null; expiresAt?: Date | null } = {}
) {
  const before = await tx.credentialStep.findUnique({ where: { userId_key: { userId, key } } });
  const data = {
    status,
    reviewerId: opts.reviewerId ?? null,
    reviewedAt: opts.reviewerId ? new Date() : before?.reviewedAt ?? null,
    ...(opts.notes !== undefined ? { notes: opts.notes } : {}),
    ...(opts.vendorRef !== undefined ? { vendorRef: opts.vendorRef } : {}),
    ...(opts.expiresAt !== undefined ? { expiresAt: opts.expiresAt } : {}),
  };
  const step = await tx.credentialStep.upsert({
    where: { userId_key: { userId, key } },
    create: { userId, key, ...data },
    update: data,
  });
  await writeAuditLogTx(tx, {
    userId: opts.reviewerId ?? userId,
    action: "CREDENTIAL_STEP_UPDATED",
    resource: "CredentialStep",
    resourceId: step.id,
    beforeState: before ? { status: before.status } : null,
    afterState: { status, key, mentorId: userId },
  });
  return step;
}

async function moduleKeysByTier(tx: Tx) {
  const modules = await tx.trainingModule.findMany({ where: { active: true }, select: { key: true, tier: true } });
  return {
    core: modules.filter((m: any) => m.tier === "CORE").map((m: any) => m.key),
    advanced: modules.filter((m: any) => m.tier === "ADVANCED").map((m: any) => m.key),
    live: modules.filter((m: any) => m.tier === "LIVE").map((m: any) => m.key),
  };
}

export async function loadLadderSnapshot(tx: Tx, userId: string, config: MonetizationConfig): Promise<LadderSnapshot> {
  const profile = await ensureProfile(tx, userId);
  const [steps, completions, modules, tiers, incidents, credentials, ratings] = await Promise.all([
    tx.credentialStep.findMany({ where: { userId } }),
    tx.trainingCompletion.findMany({ where: { userId, passed: true } }),
    tx.trainingModule.findMany({ where: { active: true }, select: { id: true, key: true, version: true } }),
    moduleKeysByTier(tx),
    tx.safetyIncident.groupBy({ by: ["status"], where: { mentorId: userId }, _count: true }),
    tx.externalCredential.count({ where: { userId, status: "VERIFIED", expiresAt: { gt: new Date() } } }),
    tx.mentorRating.findMany({ where: { mentorId: userId, createdAt: { gte: new Date(Date.now() - 365 * 86_400_000) } }, select: { score: true } }),
  ]);
  const moduleById = new Map(modules.map((m: any) => [m.id, m]));
  const passedModules = new Set<string>(
    completions
      .filter((c: any) => moduleById.get(c.moduleId)?.version === c.moduleVersion)
      .map((c: any) => moduleById.get(c.moduleId)!.key)
  );
  const count = (s: string) => (incidents as any[]).find((i) => i.status === s)?._count ?? 0;
  const rating = rollingRating(ratings.map((r: any) => r.score));
  return {
    level: profile.level,
    storedSteps: Object.fromEntries(steps.map((s: any) => [s.key, s.status])),
    probationStartedAt: profile.probationStartedAt,
    mentoringMinutes: profile.mentoringMinutes,
    ratingAverage: rating.average,
    ratingCount: rating.count,
    substantiatedIncidents: count("SUBSTANTIATED"),
    openIncidents: count("REPORTED") + count("UNDER_REVIEW"),
    passedModules,
    coreModuleKeys: tiers.core,
    advancedModuleKeys: tiers.advanced,
    liveModuleKeys: tiers.live,
    hasVerifiedUnexpiredCredential: credentials > 0,
  };
}

export async function getLadder(userId: string) {
  const config = await getMonetizationConfig();
  return withRls(SYSTEM, async (tx) => {
    const snapshot = await loadLadderSnapshot(tx, userId, config);
    const evaluation = evaluateLadder(snapshot, config.credentialing);
    const profile = await tx.mentorCredentialProfile.findUniqueOrThrow({ where: { userId } });
    const bg = await tx.backgroundCheck.findFirst({ where: { userId }, orderBy: { createdAt: "desc" }, select: { status: true, createdAt: true } });
    return {
      ...evaluation,
      matchingPaused: profile.matchingPaused || profile.recertPaused,
      recertOverdue: profile.recertPaused,
      payoutsPaused: profile.payoutsPaused,
      recertDueAt: profile.recertDueAt,
      backgroundCheck: bg,
    };
  });
}

// ── Application & interview ───────────────────────────────────────────────────

export async function submitApplication(userId: string, statement: string) {
  const text = statement.trim();
  if (text.length < 100) throw new CredentialError("Please write at least a short paragraph (100+ characters) about your lived experience.");
  await withRls(SYSTEM, async (tx) => {
    const profile = await ensureProfile(tx, userId);
    await tx.mentorCredentialProfile.update({ where: { id: profile.id }, data: { applicationStatement: text.slice(0, 5000) } });
    await setStep(tx, userId, "application", "PASSED");
    await setStep(tx, userId, "lived_experience", "PENDING");
  });
}

export async function requestInterview(userId: string, preferredTimes: string) {
  await withRls(SYSTEM, (tx) => setStep(tx, userId, "video_interview", "PENDING", { notes: `Preferred times: ${preferredTimes.slice(0, 500)}` }));
}

// ── Identity verification ─────────────────────────────────────────────────────

export async function startIdentityVerification(userId: string) {
  const provider = getIdentityProvider();
  const session = await provider.createSession(userId);
  await withRls(SYSTEM, async (tx) => {
    await tx.identityVerification.create({ data: { userId, provider: provider.name, vendorSessionId: session.sessionId } });
    await setStep(tx, userId, "id_verification", "PENDING", { vendorRef: session.sessionId });
  });
  return { url: session.url };
}

async function applyIdentityResult(tx: Tx, vendorSessionId: string, result: "VERIFIED" | "FAILED" | "CANCELED") {
  const iv = await tx.identityVerification.findUnique({ where: { vendorSessionId } });
  if (!iv || iv.status === result) return;
  await tx.identityVerification.update({ where: { id: iv.id }, data: { status: result } });
  await setStep(tx, iv.userId, "id_verification", result === "VERIFIED" ? "PASSED" : "FAILED", { vendorRef: vendorSessionId });
}

/** Dev-only: complete a mock identity session. */
export async function completeMockIdentity(userId: string, sessionId: string, passed: boolean) {
  if (getIdentityProvider().name !== "mock") throw new CredentialError("Not available.", 404);
  await withRls(SYSTEM, async (tx) => {
    const iv = await tx.identityVerification.findUnique({ where: { vendorSessionId: sessionId } });
    if (!iv || iv.userId !== userId) throw new CredentialError("Session not found.", 404);
    await applyIdentityResult(tx, sessionId, passed ? "VERIFIED" : "FAILED");
  });
}

registerStripeHandler(async (tx, event: Stripe.Event) => {
  if (!event.type.startsWith("identity.verification_session.")) return false;
  const vs = event.data.object as Stripe.Identity.VerificationSession;
  const map: Record<string, "VERIFIED" | "FAILED" | "CANCELED" | undefined> = {
    "identity.verification_session.verified": "VERIFIED",
    "identity.verification_session.requires_input": "FAILED",
    "identity.verification_session.canceled": "CANCELED",
  };
  const result = map[event.type];
  if (result) await applyIdentityResult(tx, vs.id, result);
  return true;
});

// ── Agreements (in-app e-signature) ───────────────────────────────────────────

function agreementVersion(key: string, config: MonetizationConfig): string {
  return key === "code_of_conduct" ? config.credentialing.codeOfConductVersion : config.credentialing.agreementVersion;
}

export async function getAgreement(key: string) {
  const a = AGREEMENTS[key];
  if (!a) throw new CredentialError("Agreement not found.", 404);
  const config = await getMonetizationConfig();
  return { key, version: agreementVersion(key, config), ...a };
}

export async function signAgreement(userId: string, key: "mentor_agreement" | "code_of_conduct", signedName: string, version: string, ip?: string, userAgent?: string) {
  const config = await getMonetizationConfig();
  if (version !== agreementVersion(key, config)) throw new CredentialError("This agreement has been updated. Please reload and review the latest version.", 409);
  if (signedName.trim().length < 2) throw new CredentialError("Type your full name to sign.");
  await withRls(SYSTEM, async (tx) => {
    await tx.agreementSignature.upsert({
      where: { userId_agreementKey_agreementVersion: { userId, agreementKey: key, agreementVersion: version } },
      create: { userId, agreementKey: key, agreementVersion: version, signedName: signedName.trim().slice(0, 200), ipAddress: ip, userAgent: userAgent?.slice(0, 300) },
      update: {},
    });
    await setStep(tx, userId, key, "PASSED", { notes: `v${version}` });
  });
}

// ── Background check (FCRA disclosure + consent + adverse action) ─────────────

export async function consentToBackgroundCheck(userId: string, input: { signedName: string; disclosureVersion: string; ip?: string; userAgent?: string; isRecheck?: boolean }) {
  const config = await getMonetizationConfig();
  if (input.disclosureVersion !== config.credentialing.agreementVersion) throw new CredentialError("The disclosure has been updated. Please reload.", 409);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, email: true } });
  const provider = getBackgroundCheckProvider();

  const check = await withRls(SYSTEM, async (tx) => {
    const open = await tx.backgroundCheck.findFirst({ where: { userId, status: { in: ["PENDING", "CONSENT_PENDING"] } } });
    if (open && open.status === "PENDING") throw new CredentialError("A background check is already in progress.", 409);
    const now = new Date();
    for (const key of ["fcra_disclosure", "fcra_authorization"]) {
      await tx.agreementSignature.upsert({
        where: { userId_agreementKey_agreementVersion: { userId, agreementKey: key, agreementVersion: input.disclosureVersion } },
        create: { userId, agreementKey: key, agreementVersion: input.disclosureVersion, signedName: input.signedName.trim().slice(0, 200), ipAddress: input.ip, userAgent: input.userAgent?.slice(0, 300) },
        update: {},
      });
    }
    return tx.backgroundCheck.create({
      data: {
        userId,
        provider: provider.name,
        status: "CONSENT_PENDING",
        disclosureVersion: input.disclosureVersion,
        disclosureAcceptedAt: now,
        consentAcceptedAt: now,
        consentIp: input.ip,
        isRecheck: input.isRecheck ?? false,
      },
    });
  });

  const invite = await provider.invite(user);
  await withRls(SYSTEM, async (tx) => {
    await tx.backgroundCheck.update({ where: { id: check.id }, data: { status: "PENDING", vendorCandidateId: invite.candidateId, vendorReportId: invite.reportId ?? null } });
    await setStep(tx, userId, "background_check", "PENDING", { vendorRef: invite.candidateId });
  });
  return { invitationUrl: invite.invitationUrl ?? null };
}

/** Background-check states in which the vendor (not a person) still owns the outcome. */
const VENDOR_UPDATABLE = new Set(["CONSENT_PENDING", "PENDING"]);
/** How long after an invite we keep asking the vendor to retry an unmatched result. */
const BG_INVITE_IN_FLIGHT_MS = 60 * 60_000;

export async function applyBackgroundResult(evt: BackgroundWebhookEvent): Promise<"processed" | "duplicate" | "ignored"> {
  return withRls(SYSTEM, async (tx) => {
    const seen = await tx.processedWebhookEvent.findUnique({ where: { id: `bg:${evt.eventId}` } });
    if (seen) return "duplicate";
    const check =
      (await tx.backgroundCheck.findUnique({ where: { vendorReportId: evt.reportId } })) ??
      (evt.candidateId ? await tx.backgroundCheck.findFirst({ where: { vendorCandidateId: evt.candidateId }, orderBy: { createdAt: "desc" } }) : null);
    if (!check) {
      // The vendor can answer before our post-invite update (which stores its
      // ids) commits. While such an invite is in flight, fail so the vendor
      // retries. Otherwise the event will never match (e.g. a vendor account
      // shared with another environment): record it as ignored instead of
      // failing forever, which can get the whole webhook endpoint disabled.
      const inviteInFlight = await tx.backgroundCheck.count({
        where: { status: "CONSENT_PENDING", vendorCandidateId: null, createdAt: { gte: new Date(Date.now() - BG_INVITE_IN_FLIGHT_MS) } },
      });
      if (inviteInFlight > 0) throw new CredentialError(`No background check matches report ${evt.reportId} yet; retry.`, 503);
      await tx.processedWebhookEvent.create({ data: { id: `bg:${evt.eventId}`, provider: "background", type: evt.result } });
      await writeAuditLogTx(tx, {
        action: "CREDENTIAL_BG_UNMATCHED_EVENT",
        resource: "BackgroundCheck",
        metadata: { vendorReportId: evt.reportId, vendorCandidateId: evt.candidateId ?? null, vendorResult: evt.result },
      });
      return "ignored";
    }
    await tx.processedWebhookEvent.create({ data: { id: `bg:${evt.eventId}`, provider: "background", type: evt.result } });
    // Vendor results only move a check forward while it's still waiting on the
    // vendor. Once a person owns it (CONSIDER review, FCRA adverse-action steps,
    // or cleared after review), a late or re-sent vendor event must not undo
    // their decision or restart the FCRA wait. Record it for the reviewer.
    if (!VENDOR_UPDATABLE.has(check.status)) {
      await writeAuditLogTx(tx, {
        action: "CREDENTIAL_BG_VENDOR_UPDATE_IGNORED",
        resource: "BackgroundCheck",
        resourceId: check.id,
        metadata: { currentStatus: check.status, vendorResult: evt.result, vendorReportId: evt.reportId, mentorId: check.userId },
      });
      return "ignored";
    }
    const status = evt.result === "CLEAR" ? "CLEAR" : evt.result === "CONSIDER" ? "CONSIDER" : evt.result === "CANCELED" ? "CANCELED" : "PENDING";
    await tx.backgroundCheck.update({ where: { id: check.id }, data: { status, vendorReportId: evt.reportId } });
    // CONSIDER never auto-fails: a human runs the FCRA adverse-action process.
    await setStep(tx, check.userId, "background_check", status === "CLEAR" ? "PASSED" : "PENDING", {
      vendorRef: evt.reportId,
      notes: status === "CONSIDER" ? "Needs adverse-action review" : status === "CANCELED" ? "Canceled by vendor" : null,
    });
    return "processed";
  });
}

export async function adminPreAdverseAction(adminId: string, checkId: string) {
  const config = await getMonetizationConfig();
  const check = await withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.backgroundCheck.findUnique({ where: { id: checkId } });
    if (!c || c.status !== "CONSIDER") throw new CredentialError("Pre-adverse notice applies only to checks marked CONSIDER.", 409);
    await tx.backgroundCheck.update({ where: { id: c.id }, data: { status: "PRE_ADVERSE_SENT", preAdverseSentAt: new Date() } });
    await writeAuditLogTx(tx, { userId: adminId, action: "CREDENTIAL_PRE_ADVERSE_SENT", resource: "BackgroundCheck", resourceId: c.id });
    return c;
  });
  const user = await prisma.user.findUnique({ where: { id: check.userId }, select: { email: true } });
  if (user) {
    await sendNotificationEmail(user.email, "Notice about your MyAlongside background check", [
      "We may decide not to move your mentor application forward based in whole or in part on information in your background check (consumer report).",
      "The screening company will send you a copy of the report and a summary of your rights under the Fair Credit Reporting Act. (PLACEHOLDER — counsel to supply the final pre-adverse action notice.)",
      `You have ${config.credentialing.adverseActionWaitDays} business days to dispute anything inaccurate directly with the screening company or to share context with us by replying to this email. No final decision will be made before then.`,
    ]);
  }
}

export async function adminFinalAdverseAction(adminId: string, checkId: string) {
  const config = await getMonetizationConfig();
  const check = await withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.backgroundCheck.findUnique({ where: { id: checkId } });
    if (!c || c.status !== "PRE_ADVERSE_SENT" || !c.preAdverseSentAt) throw new CredentialError("Send the pre-adverse notice first.", 409);
    // Calendar-day approximation of the business-day wait; counsel may lengthen it in config.
    const waitMs = Math.ceil((config.credentialing.adverseActionWaitDays * 7) / 5) * 86_400_000;
    if (Date.now() - c.preAdverseSentAt.getTime() < waitMs) throw new CredentialError("The waiting period after the pre-adverse notice hasn't ended yet.", 409);
    await tx.backgroundCheck.update({ where: { id: c.id }, data: { status: "ADVERSE_FINAL", adverseFinalAt: new Date() } });
    await setStep(tx, c.userId, "background_check", "FAILED", { reviewerId: adminId, notes: "Final adverse action" });
    await writeAuditLogTx(tx, { userId: adminId, action: "CREDENTIAL_FINAL_ADVERSE_SENT", resource: "BackgroundCheck", resourceId: c.id });
    return c;
  });
  const user = await prisma.user.findUnique({ where: { id: check.userId }, select: { email: true } });
  if (user) {
    await sendNotificationEmail(user.email, "Update on your MyAlongside mentor application", [
      "After the waiting period, we've decided not to move your mentor application forward, based in whole or in part on your background check.",
      "The screening company did not make this decision and can't explain why it was made. You have the right to a free copy of your report within 60 days and to dispute its accuracy with the screening company. (PLACEHOLDER — counsel to supply the final adverse action notice, including the agency's contact details.)",
    ]);
  }
}

export async function adminClearBackgroundCheck(adminId: string, checkId: string, note: string) {
  await withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.backgroundCheck.findUnique({ where: { id: checkId } });
    if (!c || !["CONSIDER", "PRE_ADVERSE_SENT"].includes(c.status)) throw new CredentialError("Only checks under review can be cleared.", 409);
    await tx.backgroundCheck.update({ where: { id: c.id }, data: { status: "CLEAR" } });
    await setStep(tx, c.userId, "background_check", "PASSED", { reviewerId: adminId, notes: `Cleared after individualized review: ${note.slice(0, 300)}` });
  });
}

// ── Training (LMS) ────────────────────────────────────────────────────────────

export async function listTraining(userId: string) {
  return withRls(SYSTEM, async (tx) => {
    const [modules, completions] = await Promise.all([
      tx.trainingModule.findMany({ where: { active: true }, orderBy: [{ tier: "asc" }, { sortOrder: "asc" }] }),
      tx.trainingCompletion.findMany({ where: { userId } }),
    ]);
    const byModule = new Map(completions.map((c: any) => [c.moduleId, c]));
    return modules.map((m: any) => {
      const c: any = byModule.get(m.id);
      return {
        key: m.key,
        title: m.title,
        tier: m.tier,
        lifeEventSlug: m.lifeEventSlug,
        passPercent: m.passPercent,
        status: c && c.moduleVersion === m.version ? (c.passed ? "PASSED" : "FAILED") : c ? "OUTDATED" : "NOT_STARTED",
        bestScore: c?.scorePercent ?? null,
        attempts: c?.attempts ?? 0,
      };
    });
  });
}

export async function getModule(key: string) {
  const m = await withRls(SYSTEM, (tx) => tx.trainingModule.findUnique({ where: { key } }));
  if (!m || !m.active) throw new CredentialError("Module not found.", 404);
  return { key: m.key, title: m.title, tier: m.tier, version: m.version, passPercent: m.passPercent, lessons: m.lessons, quiz: publicQuiz(m.quiz as unknown as QuizQuestion[]) };
}

export async function submitQuiz(userId: string, key: string, answers: Record<string, number>) {
  const config = await getMonetizationConfig();
  return withRls(SYSTEM, async (tx) => {
    const m = await tx.trainingModule.findUnique({ where: { key } });
    if (!m || !m.active) throw new CredentialError("Module not found.", 404);
    const { scorePercent, correct, total } = gradeQuiz(m.quiz as unknown as QuizQuestion[], answers);
    const threshold = Math.max(m.passPercent, config.credentialing.quizPassPercent);
    const passed = scorePercent >= threshold;
    const prev = await tx.trainingCompletion.findUnique({ where: { userId_moduleId: { userId, moduleId: m.id } } });
    // A pass at the current version is never overwritten by a later failed attempt.
    const keepPrevPass = prev && prev.passed && prev.moduleVersion === m.version && !passed;
    const completion = await tx.trainingCompletion.upsert({
      where: { userId_moduleId: { userId, moduleId: m.id } },
      create: { userId, moduleId: m.id, moduleVersion: m.version, scorePercent, passed },
      update: keepPrevPass
        ? { attempts: { increment: 1 } }
        : { moduleVersion: m.version, scorePercent, passed, attempts: { increment: 1 }, completedAt: new Date() },
    });
    await writeAuditLogTx(tx, { userId, action: passed ? "CREDENTIAL_MODULE_PASSED" : "CREDENTIAL_MODULE_FAILED", resource: "TrainingCompletion", resourceId: completion.id, metadata: { key, scorePercent } });
    return { passed, scorePercent, correct, total, passPercent: threshold };
  });
}

// ── External credentials ──────────────────────────────────────────────────────

export async function addExternalCredential(userId: string, input: { credentialType: string; issuingBody: string; credentialNumber: string; state?: string; expiresAt: Date }) {
  const config = await getMonetizationConfig();
  if (!config.credentialing.acceptedCredentialTypes.includes(input.credentialType)) throw new CredentialError("That credential type isn't accepted.");
  if (input.expiresAt <= new Date()) throw new CredentialError("That credential has already expired.");
  return withRls(SYSTEM, async (tx) => {
    const c = await tx.externalCredential.create({
      data: {
        userId,
        credentialType: input.credentialType,
        issuingBody: input.issuingBody.slice(0, 200),
        credentialNumberEnc: encryptField(input.credentialNumber.trim()),
        state: input.state?.slice(0, 2).toUpperCase() ?? null,
        expiresAt: input.expiresAt,
      },
    });
    await writeAuditLogTx(tx, { userId, action: "CREDENTIAL_EXTERNAL_SUBMITTED", resource: "ExternalCredential", resourceId: c.id });
    return { id: c.id };
  });
}

export async function uploadCredentialDocument(userId: string, credentialId: string, body: Buffer, contentType: string) {
  if (!ALLOWED_DOCUMENT_TYPES.has(contentType)) throw new CredentialError("Upload a PDF, PNG, JPEG or WebP file.", 415);
  if (!body.length || body.length > MAX_DOCUMENT_BYTES) throw new CredentialError("Files must be under 10 MB.", 413);
  const ext = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[contentType]!;
  // Owner check via user-context RLS: another mentor's credential id is invisible here.
  const cred = await withRls({ role: "MENTOR", userId }, (tx) => tx.externalCredential.findUnique({ where: { id: credentialId } }));
  if (!cred) throw new CredentialError("Credential not found.", 404);
  if (cred.status !== "PENDING") throw new CredentialError("This credential has already been reviewed.", 409);
  const key = newDocumentKey(userId, ext);
  await getDocumentStorage().put(key, body, contentType);
  await withRls(SYSTEM, async (tx) => {
    await tx.externalCredential.update({ where: { id: cred.id }, data: { documentKey: key, documentContentType: contentType } });
    await writeAuditLogTx(tx, { userId, action: "CREDENTIAL_DOCUMENT_UPLOADED", resource: "ExternalCredential", resourceId: cred.id });
  });
}

/** Owner view: never includes the full number or the document. */
export async function listMyCredentials(userId: string) {
  return withRls({ role: "MENTOR", userId }, async (tx) => {
    const rows = await tx.externalCredential.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
    return rows.map((c: any) => ({
      id: c.id,
      credentialType: c.credentialType,
      issuingBody: c.issuingBody,
      state: c.state,
      numberLast4: decryptField(c.credentialNumberEnc).slice(-4),
      expiresAt: c.expiresAt,
      status: c.status,
      hasDocument: Boolean(c.documentKey),
      rejectionReason: c.rejectionReason,
    }));
  });
}

/** Signed, short-lived URL. Owner (user-context RLS) or admin only; always audited. */
export async function credentialDocumentUrl(viewer: { userId: string; isAdmin: boolean }, credentialId: string, reason: string) {
  const config = await getMonetizationConfig();
  const ctx = viewer.isAdmin ? adminCtx(viewer.userId) : { role: "MENTOR" as const, userId: viewer.userId };
  return withRls(ctx, async (tx) => {
    const c = await tx.externalCredential.findUnique({ where: { id: credentialId } });
    if (!c?.documentKey) throw new CredentialError("Document not found.", 404);
    await writeAuditLogTx(tx, { userId: viewer.userId, action: "CREDENTIAL_DOCUMENT_VIEWED", resource: "ExternalCredential", resourceId: c.id, metadata: { reason: reason.slice(0, 300), asAdmin: viewer.isAdmin } });
    return { url: await getDocumentStorage().signedUrl(c.documentKey, config.credentialing.signedUrlTtlSeconds), expiresInSeconds: config.credentialing.signedUrlTtlSeconds };
  });
}

export async function adminReviewCredential(adminId: string, credentialId: string, decision: { verified: boolean; checklist: Record<string, boolean>; reason?: string }) {
  await withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.externalCredential.findUnique({ where: { id: credentialId } });
    if (!c || c.status !== "PENDING") throw new CredentialError("Credential is not pending review.", 409);
    if (decision.verified) {
      const required = ["documentMatchesName", "issuerVerified", "numberVerified", "notExpired", "roleIsPeer"];
      const missing = required.filter((k) => !decision.checklist[k]);
      if (missing.length) throw new CredentialError(`Complete the checklist first: ${missing.join(", ")}`);
    }
    await tx.externalCredential.update({
      where: { id: c.id },
      data: decision.verified
        ? { status: "VERIFIED", checklist: decision.checklist, verifiedById: adminId, verifiedAt: new Date() }
        : { status: "REJECTED", checklist: decision.checklist, rejectionReason: decision.reason?.slice(0, 500) ?? "Not verified" },
    });
    await writeAuditLogTx(tx, { userId: adminId, action: decision.verified ? "CREDENTIAL_EXTERNAL_VERIFIED" : "CREDENTIAL_EXTERNAL_REJECTED", resource: "ExternalCredential", resourceId: c.id, metadata: { mentorId: c.userId } });
  });
}

/** Admin view of a credential: decrypts the number for verification only. */
export async function adminGetCredential(adminId: string, credentialId: string) {
  return withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.externalCredential.findUnique({ where: { id: credentialId } });
    if (!c) throw new CredentialError("Not found.", 404);
    await writeAuditLogTx(tx, { userId: adminId, action: "CREDENTIAL_EXTERNAL_NUMBER_VIEWED", resource: "ExternalCredential", resourceId: c.id });
    return { ...c, credentialNumberEnc: undefined, credentialNumber: decryptField(c.credentialNumberEnc) };
  });
}

// ── Level grants & downgrade ──────────────────────────────────────────────────

export async function grantLevel(adminId: string, userId: string, level: 1 | 2 | 3) {
  const config = await getMonetizationConfig();
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!user) throw new CredentialError("User not found.", 404);
  if (user.role !== "MENTOR") throw new CredentialError("Change this user's role to MENTOR first (dual-control role change).", 409);

  await withRls(adminCtx(adminId), async (tx) => {
    const snapshot = await loadLadderSnapshot(tx, userId, config);
    const evaluation = evaluateLadder(snapshot, config.credentialing);
    if (level !== snapshot.level + 1) throw new CredentialError(`Levels are granted one at a time (current level ${snapshot.level}).`, 409);
    if (evaluation.qualifiesFor < level) {
      throw new CredentialError(`Not all requirements are met: ${evaluation.missingForNext.map((s) => s.label).join("; ")}`, 409);
    }
    const now = new Date();
    await tx.mentorCredentialProfile.update({
      where: { userId },
      data: {
        level,
        levelGrantedAt: now,
        levelGrantedById: adminId,
        ...(level === 1 ? { probationStartedAt: now, recertDueAt: addMonths(now, config.credentialing.recertificationMonths) } : {}),
      },
    });
    await writeAuditLogTx(tx, {
      userId: adminId,
      action: "CREDENTIAL_LEVEL_GRANTED",
      resource: "MentorCredentialProfile",
      resourceId: userId,
      beforeState: { level: snapshot.level },
      afterState: { level },
    });
  });

  if (level === 2 && (await isFeatureEnabled("pricing_v2"))) {
    await maybeGrantGraduateCredit(userId).catch((e) => console.error("[credentialing] graduate credit failed:", e));
  }
}

/**
 * Credential expired (or revoked): Level 3 → 2. Guide mentees are handled
 * gracefully: future live sessions are canceled (allowance refunded), the
 * match is paused (the conversation stays readable), and they're emailed to
 * pick a new Credentialed Guide.
 */
export async function downgradeFromGuide(tx: Tx, userId: string, reason: string): Promise<string[] | null> {
  const profile = await tx.mentorCredentialProfile.findUnique({ where: { userId } });
  if (!profile || profile.level < 3) return null;
  await tx.mentorCredentialProfile.update({ where: { userId }, data: { level: 2 } });
  await writeAuditLogTx(tx, { action: "CREDENTIAL_LEVEL_DOWNGRADED", resource: "MentorCredentialProfile", resourceId: userId, beforeState: { level: 3 }, afterState: { level: 2 }, metadata: { reason } });

  const now = new Date();
  const sessions = await tx.liveSession.findMany({ where: { mentorId: userId, status: "BOOKED", startsAt: { gt: now } } });
  for (const s of sessions) {
    await tx.liveSession.update({ where: { id: s.id }, data: { status: "CANCELED", canceledAt: now, canceledById: null, countsAgainstAllowance: false } });
    if (s.countsAgainstAllowance) {
      await tx.subscription.updateMany({ where: { id: s.subscriptionId, liveSessionsUsed: { gt: 0 } }, data: { liveSessionsUsed: { decrement: 1 } } });
    }
  }

  const guideSeekers = await tx.subscription.findMany({
    where: { status: { in: ["ACTIVE", "PAST_DUE", "TRIALING"] }, currentPeriodEnd: { gt: now }, plan: { code: "GUIDE" } },
    select: { userId: true },
  });
  const guideIds = new Set(guideSeekers.map((s: any) => s.userId));
  const matches = await tx.match.findMany({ where: { mentorId: userId, status: "ACTIVE" }, select: { id: true, seekerId: true } });
  const affected = matches.filter((m: any) => guideIds.has(m.seekerId));
  for (const m of affected) {
    await tx.match.update({ where: { id: m.id }, data: { status: "PAUSED" } });
  }
  return affected.map((m: any) => m.seekerId);
}

export async function notifyGuideMenteesOfReassignment(seekerIds: string[]) {
  if (!seekerIds.length) return;
  const users = await prisma.user.findMany({ where: { id: { in: seekerIds } }, select: { email: true } });
  for (const u of users) {
    await sendNotificationEmail(
      u.email,
      "Let's find you a new Guide",
      [
        "Your Guide can't host Guide sessions for now, so we've paused that match and canceled any upcoming live sessions (they won't count against your monthly allowance).",
        "Your conversation history stays available. Choose a new Credentialed Guide whenever you're ready — your plan and remaining sessions carry over.",
      ],
      { label: "Choose a new Guide", url: `${FRONTEND_URL}/find-mentor` }
    );
  }
}

// ── Public badges (mentee-facing) ─────────────────────────────────────────────

export interface PublicCredential {
  level: number;
  levelName: string;
  badges: string[];
}

/**
 * Badges for mentor cards/profiles. Only the level name and lived-experience
 * labels — never legal names, credential numbers or documents.
 */
export async function publicCredentialsFor(mentorIds: string[]): Promise<Map<string, PublicCredential>> {
  const out = new Map<string, PublicCredential>();
  if (!mentorIds.length || !(await isFeatureEnabled("credentialing_v2"))) return out;
  const [profiles, lived] = await Promise.all([
    withRls(SYSTEM, (tx) => tx.mentorCredentialProfile.findMany({ where: { userId: { in: mentorIds } }, select: { userId: true, level: true } })),
    prisma.userLifeEvent.findMany({
      where: { userId: { in: mentorIds }, status: { in: ["SURVIVED", "BOTH"] } },
      select: { userId: true, lifeEvent: { select: { label: true } } },
    }),
  ]);
  const levelBy = new Map(profiles.map((p: any) => [p.userId, p.level]));
  for (const id of mentorIds) {
    const level = levelBy.get(id) ?? 0;
    const badges = level >= 1 ? [MENTOR_LEVEL_NAMES[level]] : [];
    for (const l of lived.filter((x) => x.userId === id)) badges.push(`Lived it: ${l.lifeEvent.label}`);
    out.set(id, { level, levelName: MENTOR_LEVEL_NAMES[level], badges });
  }
  return out;
}

// ── Admin queue ───────────────────────────────────────────────────────────────

export async function adminCredentialQueue(adminId: string) {
  const config = await getMonetizationConfig();
  return withRls(adminCtx(adminId), async (tx) => {
    const [pendingSteps, considerChecks, pendingCredentials, profiles] = await Promise.all([
      tx.credentialStep.findMany({ where: { status: "PENDING", key: { in: ["lived_experience", "video_interview", "supervisor_review_1", "supervisor_review_2", "observed_session", ...(isManualBackgroundCheck() ? ["background_check"] : [])] } }, orderBy: { updatedAt: "asc" }, take: 200 }),
      tx.backgroundCheck.findMany({ where: { status: { in: ["CONSIDER", "PRE_ADVERSE_SENT"] } }, orderBy: { updatedAt: "asc" } }),
      tx.externalCredential.findMany({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" }, select: { id: true, userId: true, credentialType: true, issuingBody: true, state: true, expiresAt: true, documentKey: true, createdAt: true } }),
      tx.mentorCredentialProfile.findMany({ where: { level: { lt: 3 } }, take: 500 }),
    ]);
    const readyToGrant: { userId: string; level: number; qualifiesFor: number }[] = [];
    for (const p of profiles) {
      const ev = evaluateLadder(await loadLadderSnapshot(tx, p.userId, config), config.credentialing);
      if (ev.qualifiesFor > p.level) readyToGrant.push({ userId: p.userId, level: p.level, qualifiesFor: ev.qualifiesFor });
    }
    const ids = [...new Set([...pendingSteps.map((s: any) => s.userId), ...considerChecks.map((c: any) => c.userId), ...pendingCredentials.map((c: any) => c.userId), ...readyToGrant.map((r) => r.userId)])];
    const users = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } });
    return {
      users: Object.fromEntries(users.map((u: any) => [u.id, u])),
      pendingSteps,
      backgroundChecks: considerChecks.map((c: any) => ({ id: c.id, userId: c.userId, status: c.status, preAdverseSentAt: c.preAdverseSentAt, provider: c.provider, vendorReportId: c.vendorReportId })),
      pendingCredentials: pendingCredentials.map((c: any) => ({ ...c, hasDocument: Boolean(c.documentKey), documentKey: undefined })),
      readyToGrant,
    };
  });
}

export async function adminSetStep(adminId: string, userId: string, key: StepKey, status: StepStatus, notes?: string) {
  const reviewable: StepKey[] = ["lived_experience", "video_interview", "supervisor_review_1", "supervisor_review_2", "observed_session"];
  if (key === "background_check" && isManualBackgroundCheck()) return adminSetManualBackgroundCheck(adminId, userId, status, notes);
  if (!reviewable.includes(key)) throw new CredentialError("That step is set automatically.", 400);
  await withRls(adminCtx(adminId), (tx) => setStep(tx, userId, key, status, { reviewerId: adminId, notes: notes?.slice(0, 1000) ?? null }));
}

/**
 * Manual background checks: Pass clears the check. Fail does NOT reject the
 * mentor outright — it moves the check to CONSIDER so the FCRA pre-adverse →
 * final-adverse notices still go out from the background-check queue.
 */
async function adminSetManualBackgroundCheck(adminId: string, userId: string, status: StepStatus, notes?: string) {
  await withRls(adminCtx(adminId), async (tx) => {
    const c = await tx.backgroundCheck.findFirst({ where: { userId, status: "PENDING" }, orderBy: { createdAt: "desc" } });
    if (!c) throw new CredentialError("This mentor has no background check awaiting a result (they must authorize it first).", 409);
    const note = notes?.slice(0, 1000) ?? null;
    if (status === "PASSED") {
      await tx.backgroundCheck.update({ where: { id: c.id }, data: { status: "CLEAR" } });
      await setStep(tx, userId, "background_check", "PASSED", { reviewerId: adminId, notes: note });
    } else if (status === "FAILED") {
      await tx.backgroundCheck.update({ where: { id: c.id }, data: { status: "CONSIDER" } });
      await setStep(tx, userId, "background_check", "PENDING", { reviewerId: adminId, notes: note ? `Needs adverse-action review: ${note}` : "Needs adverse-action review" });
    }
  });
}
