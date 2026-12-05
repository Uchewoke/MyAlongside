// GET /api/cron/followups: sends the guide follow-up emails that are due.
// Vercel Cron calls it hourly (apps/web/vercel.json) with "Authorization: Bearer <CRON_SECRET>".
import { createHash, timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { IS_PRODUCTION, emailConfigError } from '@/lib/email/config';
import { runFollowups } from '@/lib/email/followups';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) return false;
  const given = req.headers.get('authorization') ?? '';
  // Compare hashes so the check takes the same time whatever was sent.
  const h = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(h(given), h(`Bearer ${secret}`));
}

export async function GET(req: Request) {
  if (!authorized(req)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }

  const configError = emailConfigError();
  if (configError) {
    console.error(`[cron/followups] not sending: ${configError}`);
    return NextResponse.json({ ok: false, error: configError }, { status: 500 });
  }

  // Testing only: pretend it's N days later, so days 1, 3 and 7 can be checked
  // without waiting. Ignored on the live site.
  const offsetDays = IS_PRODUCTION ? 0 : Number(process.env.FOLLOWUP_TEST_DAYS_OFFSET) || 0;
  const now = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);

  try {
    const summary = await runFollowups({ now });
    console.log('[cron/followups]', JSON.stringify({ ...summary, offsetDays }));
    return NextResponse.json({ ok: true, offsetDays, ...summary });
  } catch (err) {
    console.error('[cron/followups] failed', err);
    return NextResponse.json({ ok: false, error: 'run_failed' }, { status: 500 });
  }
}
