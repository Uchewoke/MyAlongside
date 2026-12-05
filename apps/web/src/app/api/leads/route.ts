// POST /api/leads: receives the guide form, checks it, and saves it to the `leads` table in Neon.
import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { cleanLead } from '@/lib/leads';

export async function POST(req: Request) {
  // Only accept submissions from your own site.
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (origin && host && new URL(origin).host !== host) {
    return NextResponse.json({ ok: false, error: 'forbidden' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }

  const { spam, valid, lead } = cleanLead(body);

  // Bots get a normal-looking "ok" so they don't learn to dodge the trap. Nothing is saved.
  if (spam) return NextResponse.json({ ok: true });

  if (!valid) {
    return NextResponse.json({ ok: false, error: 'invalid_email' }, { status: 400 });
  }

  try {
    // ON CONFLICT DO NOTHING: if this email already signed up, keep the first row,
    // so the channel that first brought them in is never overwritten.
    await db().query(
      `insert into leads (
         email, first_name, life_event, lead_magnet, consent_email, consent_text,
         utm_source, utm_medium, utm_campaign, utm_content, utm_term,
         gclid, fbclid, referrer, landing_page
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       on conflict (email) do nothing`,
      [
        lead.email,
        lead.firstName,
        lead.lifeEvent,
        lead.leadMagnet,
        lead.consentEmail,
        lead.consentText,
        lead.utmSource,
        lead.utmMedium,
        lead.utmCampaign,
        lead.utmContent,
        lead.utmTerm,
        lead.gclid,
        lead.fbclid,
        lead.referrer,
        lead.landingPage,
      ],
    );
  } catch (err) {
    console.error('[api/leads] save failed', err);
    return NextResponse.json({ ok: false, error: 'save_failed' }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
