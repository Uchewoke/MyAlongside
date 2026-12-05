'use server';
// Everything the CRM can change. Each action checks the CRM password session first.
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { db, inTransaction } from '@/lib/db';
import { endSession, passwordMatches, requireCrm, startSession } from './auth';
import { isStatus, statusLabel } from './statuses';

const UUID = /^[0-9a-f-]{36}$/i;

export async function signIn(formData: FormData) {
  const password = String(formData.get('password') ?? '');
  if (!passwordMatches(password)) {
    await new Promise((r) => setTimeout(r, 700)); // slows down password guessing
    redirect('/crm/login?error=1');
  }
  await startSession();
  redirect('/crm');
}

export async function signOut() {
  await endSession();
  redirect('/crm/login');
}

export async function changeStatus(formData: FormData) {
  await requireCrm();
  const leadId = String(formData.get('leadId') ?? '');
  const to = String(formData.get('status') ?? '');
  if (!UUID.test(leadId) || !isStatus(to)) return;

  await inTransaction(async (c) => {
    // Lock the row so two quick clicks can't log the same change twice
    const cur = await c.query<{ status: string }>('select status from leads where id = $1 for update', [leadId]);
    const from = cur.rows[0]?.status;
    if (!from || from === to) return;
    await c.query('update leads set status = $1 where id = $2', [to, leadId]);
    await c.query(
      `insert into lead_events (lead_id, type, from_status, to_status, detail)
       values ($1, 'status_changed', $2, $3, $4)`,
      [leadId, from, to, `Moved from ${statusLabel(from)} to ${statusLabel(to)}`],
    );
  });
  revalidatePath('/crm', 'layout');
}

export async function addNote(formData: FormData) {
  await requireCrm();
  const leadId = String(formData.get('leadId') ?? '');
  const body = String(formData.get('note') ?? '')
    .trim()
    .slice(0, 5000);
  if (!UUID.test(leadId) || !body) return;

  // Only adds the note if the lead exists
  await db().query(
    `insert into lead_events (lead_id, type, detail)
     select id, 'note', $2 from leads where id = $1`,
    [leadId, body],
  );
  revalidatePath(`/crm/${leadId}`);
}
