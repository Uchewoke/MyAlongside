// Keeps the CRM in step with the rest of MyAlongside.
// Safe to call for any email: if that person never downloaded the guide, nothing happens.
//
// Use it from this website (Next.js), for example in a route that handles sign-ups:
//
//   import { markLeadStatus } from '@/lib/crm/sync';
//   await markLeadStatus(user.email, 'trial_started', 'Signed up for the free trial');
//
// Your sign-up and Stripe code live in the backend, so the backend has its own copy of
// this logic in plain SQL. See "Automatic status updates" in README.md.
import { inTransaction } from '@/lib/db';
import { STATUS_RANK, isStatus, statusLabel, type StatusId } from './statuses';

export async function markLeadStatus(email: string, to: StatusId, reason: string): Promise<boolean> {
  try {
    return await inTransaction(async (c) => {
      const cur = await c.query<{ id: string; status: string }>(
        'select id, status from leads where email = $1 for update',
        [email.trim().toLowerCase()],
      );
      const lead = cur.rows[0];
      if (!lead || lead.status === to) return false;

      // Only move forward (New → Nurturing → Trial → Paying). Unsubscribed always applies.
      const from = isStatus(lead.status) ? lead.status : 'new';
      if (to !== 'unsubscribed' && STATUS_RANK[from] >= STATUS_RANK[to]) return false;

      await c.query('update leads set status = $1 where id = $2', [to, lead.id]);
      await c.query(
        `insert into lead_events (lead_id, type, from_status, to_status, detail)
         values ($1, 'status_changed', $2, $3, $4)`,
        [lead.id, from, to, `${reason} (automatic: ${statusLabel(from)} → ${statusLabel(to)})`],
      );
      return true;
    });
  } catch (err) {
    // Never let a CRM update break sign-up or payments
    console.error('[crm] markLeadStatus failed', err);
    return false;
  }
}
