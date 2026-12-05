// The guide follow-up sequence: who is due which email, and sending it exactly once.
//
// Each step is "claimed" by inserting its email_sends row before calling Resend.
// The unique (lead_id, sequence, step) key means the hourly cron and the instant
// day-0 send can never both send the same step. A failed send stays "failed" and
// is not retried automatically: it shows on the lead's CRM page instead.
import { db, inTransaction } from '@/lib/db';
import { IS_PRODUCTION, dailyCap, emailConfigError, mayEmail, testAllowlist } from './config';
import { sendEmail } from './send';
import { FOLLOWUP_STEPS, guideFollowup, type FollowupStep } from './templates/guide-followup';
import { unsubscribeUrl } from './unsubscribe';

export const SEQUENCE = 'guide_followup';
const DAY_MS = 24 * 60 * 60 * 1000;
/** Never two emails from this sequence to one person within this gap. */
const MIN_GAP_MS = 20 * 60 * 60 * 1000;

type LeadForEmail = { id: string; email: string; firstName: string | null };

export type StepOutcome = 'sent' | 'failed' | 'not_due';

/** Emails already sent or in progress in the last 24 hours, all sequences. */
async function sentInLastDay(): Promise<number> {
  const r = await db().query<{ n: number }>(
    `select count(*)::int as n from email_sends
     where status in ('sending', 'sent') and created_at > now() - interval '24 hours'`,
  );
  return r.rows[0]?.n ?? 0;
}

/** Claims and sends one step to one lead. Never sends a step twice. */
export async function sendStep(lead: LeadForEmail, step: FollowupStep): Promise<StepOutcome> {
  // Claim the step, only if the lead still wants emails.
  const claim = await db().query<{ id: string }>(
    `insert into email_sends (lead_id, sequence, step, status)
     select id, $2, $3, 'sending' from leads
     where id = $1 and status in ('new', 'nurturing') and consent_email = true
     on conflict (lead_id, sequence, step) do nothing
     returning id`,
    [lead.id, SEQUENCE, step],
  );
  const sendId = claim.rows[0]?.id;
  if (!sendId) return 'not_due'; // already sent, or the lead unsubscribed / started a trial

  const unsubscribe = unsubscribeUrl(lead.id);
  const email = guideFollowup(step, { firstName: lead.firstName, unsubscribeUrl: unsubscribe });
  const result = await sendEmail({
    to: lead.email,
    ...email,
    unsubscribeUrl: unsubscribe,
    idempotencyKey: `${SEQUENCE}/${lead.id}/${step}`,
  });

  if (!result.ok) {
    await db().query(`update email_sends set status = 'failed', error = $2 where id = $1`, [
      sendId,
      result.error.slice(0, 500),
    ]);
    console.error(`[email] ${SEQUENCE} day ${step} failed for lead ${lead.id}: ${result.error}`);
    return 'failed';
  }

  await inTransaction(async (c) => {
    await c.query(`update email_sends set status = 'sent', provider_id = $2 where id = $1`, [sendId, result.id]);
    // First email out: the lead is now being nurtured.
    const moved = await c.query(`update leads set status = 'nurturing' where id = $1 and status = 'new' returning id`, [
      lead.id,
    ]);
    if (moved.rowCount) {
      await c.query(
        `insert into lead_events (lead_id, type, from_status, to_status, detail)
         values ($1, 'status_changed', 'new', 'nurturing', 'First follow-up email sent (automatic: New → Nurturing)')`,
        [lead.id],
      );
    }
  });
  return 'sent';
}

/**
 * Day 0, sent right after the guide form is saved. Never throws: the cron
 * picks up anything this misses.
 */
export async function sendDayZero(lead: LeadForEmail): Promise<void> {
  try {
    const configError = emailConfigError();
    if (configError) {
      console.warn(`[email] day 0 not sent: ${configError}`);
      return;
    }
    if (!mayEmail(lead.email)) return; // preview/local: only the test allowlist
    if ((await sentInLastDay()) >= dailyCap()) return; // the cron sends it once there's room
    await sendStep(lead, 0);
  } catch (err) {
    console.error('[email] day 0 send failed', err);
  }
}

export type RunSummary = {
  candidates: number;
  due: number;
  sent: number;
  failed: number;
  capRemaining: number;
  capReached: boolean;
  testMode: boolean;
};

/** Finds every lead due their next step and sends it, within the daily cap. */
export async function runFollowups(opts: { now: Date }): Promise<RunSummary> {
  const now = opts.now.getTime();
  let remaining = Math.max(0, dailyCap() - (await sentInLastDay()));
  const allow = IS_PRODUCTION ? null : testAllowlist();

  const res = await db().query<{
    id: string;
    email: string;
    firstName: string | null;
    createdAt: Date;
    steps: number[];
    lastAt: Date | null;
  }>(
    `select l.id, l.email::text as email, l.first_name as "firstName", l.created_at as "createdAt",
            coalesce(array_agg(s.step) filter (where s.id is not null), '{}') as steps,
            max(s.created_at) as "lastAt"
     from leads l
     left join email_sends s on s.lead_id = l.id and s.sequence = $1
     where l.status in ('new', 'nurturing') and l.consent_email = true
       ${allow ? 'and lower(l.email::text) = any($2::text[])' : ''}
     group by l.id
     having count(s.id) < ${FOLLOWUP_STEPS.length}
     order by l.created_at
     limit 2000`,
    allow ? [SEQUENCE, allow] : [SEQUENCE],
  );

  const summary: RunSummary = {
    candidates: res.rows.length,
    due: 0,
    sent: 0,
    failed: 0,
    capRemaining: remaining,
    capReached: false,
    testMode: !IS_PRODUCTION,
  };

  for (const lead of res.rows) {
    const done = new Set(lead.steps.map(Number));
    const next = FOLLOWUP_STEPS.find((s) => !done.has(s));
    if (next === undefined) continue;
    if (lead.createdAt.getTime() + next * DAY_MS > now) continue; // not that day yet
    if (lead.lastAt && now - lead.lastAt.getTime() < MIN_GAP_MS) continue; // one email a day at most

    summary.due++;
    if (remaining <= 0) {
      summary.capReached = true;
      continue;
    }
    const outcome = await sendStep(lead, next);
    if (outcome === 'sent') {
      summary.sent++;
      remaining--;
    } else if (outcome === 'failed') {
      summary.failed++;
      remaining--; // a failed call may still count against the provider's limit
    }
  }
  summary.capRemaining = remaining;
  return summary;
}
