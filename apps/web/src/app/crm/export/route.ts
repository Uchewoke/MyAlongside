// GET /crm/export: downloads the leads you're looking at as a CSV file (opens in Excel or Google Sheets).
import { isCrmSignedIn } from '@/lib/crm/auth';
import { allLeadsFor } from '@/lib/crm/queries';

const COLUMNS = [
  ['created_at', 'Signed up'],
  ['email', 'Email'],
  ['firstName', 'First name'],
  ['status', 'Status'],
  ['utmSource', 'Source'],
  ['utmMedium', 'Medium'],
  ['utmCampaign', 'Campaign'],
  ['utmContent', 'Content'],
  ['utmTerm', 'Term'],
  ['lifeEvent', 'Life event'],
  ['leadMagnet', 'Lead magnet'],
  ['consentEmail', 'Email consent'],
  ['referrer', 'Came from'],
  ['landingPage', 'Landing page'],
] as const;

function cell(v: unknown): string {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  // Stop spreadsheet apps from running anything that looks like a formula
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: Request) {
  if (!(await isCrmSignedIn())) {
    return new Response('Sign in to the CRM first.', { status: 401 });
  }
  const sp = new URL(req.url).searchParams;
  const leads = await allLeadsFor({
    q: sp.get('q') ?? undefined,
    status: sp.get('status') ?? undefined,
    source: sp.get('source') ?? undefined,
    range: sp.get('range') ?? undefined,
  });

  const lines = [COLUMNS.map(([, label]) => label).join(',')];
  for (const l of leads) {
    const row = l as unknown as Record<string, unknown>;
    lines.push(COLUMNS.map(([key]) => cell(key === 'created_at' ? l.createdAt : row[key])).join(','));
  }

  const date = new Date().toISOString().slice(0, 10);
  return new Response('﻿' + lines.join('\r\n'), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="myalongside-leads-${date}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
