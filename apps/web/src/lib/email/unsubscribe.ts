// Unsubscribe links. The token is an HMAC of the lead id, so a link only works
// for the lead it was made for and nobody can guess another lead's link.
// No table is needed.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { inTransaction } from '@/lib/db';
import { SITE_URL } from './config';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret(): string {
  const s = process.env.UNSUBSCRIBE_SECRET;
  if (!s || s.length < 32) throw new Error('UNSUBSCRIBE_SECRET must be set (32+ characters).');
  return s;
}

export function unsubscribeToken(leadId: string): string {
  return createHmac('sha256', secret()).update(`unsubscribe:${leadId.toLowerCase()}`).digest('base64url');
}

export function unsubscribeUrl(leadId: string): string {
  const q = new URLSearchParams({ l: leadId, t: unsubscribeToken(leadId) });
  return `${SITE_URL}/api/email/unsubscribe?${q.toString()}`;
}

export function verifyUnsubscribe(leadId: string | null, token: string | null): leadId is string {
  if (!leadId || !token || !UUID.test(leadId)) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(unsubscribeToken(leadId));
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Marks the lead unsubscribed and logs it in the CRM history. Safe to call twice. */
export async function unsubscribeLead(leadId: string): Promise<'done' | 'already' | 'not_found'> {
  return inTransaction(async (c) => {
    const cur = await c.query<{ status: string }>('select status from leads where id = $1 for update', [leadId]);
    const from = cur.rows[0]?.status;
    if (!from) return 'not_found';
    if (from === 'unsubscribed') return 'already';
    await c.query(`update leads set status = 'unsubscribed' where id = $1`, [leadId]);
    await c.query(
      `insert into lead_events (lead_id, type, from_status, to_status, detail)
       values ($1, 'status_changed', $2, 'unsubscribed', 'Unsubscribed from emails (link in email)')`,
      [leadId, from],
    );
    return 'done';
  });
}
