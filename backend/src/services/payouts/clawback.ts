/**
 * Clawback: when a mentee payment is refunded or disputed, reverse every
 * earning that payment funded.
 *
 *  - PENDING / AVAILABLE earnings  → marked REVERSED (never paid out).
 *  - PAID earnings                 → a negative CLAWBACK event, AVAILABLE
 *                                    immediately, nets against the next payout.
 *  - A quality bonus computed on a reversed earning is reduced proportionally.
 *
 * Idempotent: keys are derived from the reversed event id.
 */

import type { Tx } from "../../lib/rls";
import { writeAuditLogTx } from "../../lib/audit";

export interface ClawbackResult {
  reversed: number;
  clawedBackCents: number;
}

export async function clawbackForPayment(tx: Tx, paymentId: string, reason: string, qualityBonusPercent: number): Promise<ClawbackResult> {
  const events = await tx.earningEvent.findMany({
    where: { paymentId, amountCents: { gt: 0 }, status: { not: "REVERSED" }, type: { notIn: ["CLAWBACK", "ADJUSTMENT"] } },
  });
  const now = new Date();
  let reversed = 0;
  let clawedBackCents = 0;

  for (const ev of events) {
    if (ev.status === "PAID") {
      const created = await tx.earningEvent.upsert({
        where: { idempotencyKey: `clawback:${ev.id}` },
        update: {},
        create: {
          mentorId: ev.mentorId,
          type: "CLAWBACK",
          amountCents: -ev.amountCents,
          status: "AVAILABLE",
          periodMonth: ev.periodMonth,
          menteeId: ev.menteeId,
          menteeAlias: ev.menteeAlias,
          subscriptionId: ev.subscriptionId,
          paymentId,
          reversesEventId: ev.id,
          idempotencyKey: `clawback:${ev.id}`,
          availableAt: now,
          reason,
        },
      });
      clawedBackCents += -created.amountCents;
    } else {
      await tx.earningEvent.update({ where: { id: ev.id }, data: { status: "REVERSED", reason, payoutId: null } });
      clawedBackCents += ev.amountCents;
    }
    reversed++;

    // Proportional quality-bonus reduction for the same mentor + month.
    const bonus = await tx.earningEvent.findFirst({
      where: { mentorId: ev.mentorId, periodMonth: ev.periodMonth, type: "QUALITY_BONUS", status: { not: "REVERSED" } },
    });
    if (bonus && ev.type !== "RETENTION_BONUS") {
      const cut = Math.round((ev.amountCents * qualityBonusPercent) / 100);
      if (cut > 0) {
        await tx.earningEvent.upsert({
          where: { idempotencyKey: `clawback-bonus:${ev.id}` },
          update: {},
          create: {
            mentorId: ev.mentorId,
            type: "CLAWBACK",
            amountCents: -cut,
            status: "AVAILABLE",
            periodMonth: ev.periodMonth,
            reversesEventId: bonus.id,
            idempotencyKey: `clawback-bonus:${ev.id}`,
            availableAt: now,
            reason: `${reason} (quality bonus share)`,
          },
        });
        clawedBackCents += cut;
      }
    }

    await writeAuditLogTx(tx, {
      action: ev.status === "PAID" ? "EARNING_CLAWBACK_CREATED" : "EARNING_REVERSED",
      resource: "EarningEvent",
      resourceId: ev.id,
      metadata: { paymentId, reason, amountCents: ev.amountCents, mentorId: ev.mentorId },
    });
  }

  return { reversed, clawedBackCents };
}
