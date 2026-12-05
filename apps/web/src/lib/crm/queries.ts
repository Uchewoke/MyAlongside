// Read-only database queries for the CRM pages (plain SQL against Neon).
import { db } from '@/lib/db';
import { PIPELINE_STAGES, STATUS_IDS, isStatus, type StatusId } from './statuses';

export const PAGE_SIZE = 50;

export const RANGES = [
  { id: '7', label: 'Last 7 days', days: 7 },
  { id: '30', label: 'Last 30 days', days: 30 },
  { id: '90', label: 'Last 90 days', days: 90 },
  { id: '365', label: 'Last 12 months', days: 365 },
  { id: 'all', label: 'All time', days: null },
] as const;

export function sinceFor(rangeId: string | undefined): Date | null {
  const r = RANGES.find((x) => x.id === rangeId);
  if (!r || r.days === null) return null;
  return new Date(Date.now() - r.days * 24 * 60 * 60 * 1000);
}

export type LeadRow = {
  id: string;
  createdAt: Date;
  email: string;
  firstName: string | null;
  lifeEvent: string;
  leadMagnet: string | null;
  consentEmail: boolean;
  consentText: string | null;
  utmSource: string;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  gclid: string | null;
  fbclid: string | null;
  referrer: string | null;
  landingPage: string | null;
  status: string;
};

export type EventRow = {
  id: string;
  createdAt: Date;
  type: string;
  detail: string | null;
  fromStatus: string | null;
  toStatus: string | null;
};

// Column list with the names the pages use
const LEAD_COLUMNS = `
  id, created_at as "createdAt", email::text as email, first_name as "firstName",
  life_event as "lifeEvent", lead_magnet as "leadMagnet", consent_email as "consentEmail",
  consent_text as "consentText", utm_source as "utmSource", utm_medium as "utmMedium",
  utm_campaign as "utmCampaign", utm_content as "utmContent", utm_term as "utmTerm",
  gclid, fbclid, referrer, landing_page as "landingPage", status`;

export type LeadFilters = {
  q?: string;
  status?: string;
  source?: string;
  range?: string;
  page?: number;
};

/** Builds the WHERE clause for the filters, with safe $1, $2… parameters. */
function whereFor(f: LeadFilters): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  const q = f.q?.trim();
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const p = `$${params.length}`;
    parts.push(`(email::text ilike ${p} or first_name ilike ${p} or utm_campaign ilike ${p})`);
  }
  if (isStatus(f.status)) {
    params.push(f.status);
    parts.push(`status = $${params.length}`);
  }
  if (f.source) {
    params.push(f.source);
    parts.push(`utm_source = $${params.length}`);
  }
  const since = sinceFor(f.range);
  if (since) {
    params.push(since);
    parts.push(`created_at >= $${params.length}`);
  }
  return { sql: parts.length ? `where ${parts.join(' and ')}` : '', params };
}

export async function listLeads(f: LeadFilters) {
  const { sql, params } = whereFor(f);
  const page = Math.max(1, f.page ?? 1);
  const [rows, count] = await Promise.all([
    db().query<LeadRow>(
      `select ${LEAD_COLUMNS} from leads ${sql}
       order by created_at desc limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}`,
      params,
    ),
    db().query<{ n: number }>(`select count(*)::int as n from leads ${sql}`, params),
  ]);
  const total = count.rows[0]?.n ?? 0;
  return { rows: rows.rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** Every lead matching the filters, for the CSV download. */
export async function allLeadsFor(f: LeadFilters) {
  const { sql, params } = whereFor(f);
  const res = await db().query<LeadRow>(`select ${LEAD_COLUMNS} from leads ${sql} order by created_at desc`, params);
  return res.rows;
}

/** Sources that have at least one lead, most leads first (for the filter dropdown). */
export async function listSources() {
  const res = await db().query<{ source: string; count: number }>(
    `select utm_source as source, count(*)::int as count from leads group by utm_source order by count desc, source`,
  );
  return res.rows;
}

export async function pipeline() {
  const [cards, counts] = await Promise.all([
    Promise.all(
      PIPELINE_STAGES.map((status) =>
        db().query<Pick<LeadRow, 'id' | 'createdAt' | 'email' | 'firstName' | 'utmSource' | 'status'>>(
          `select id, created_at as "createdAt", email::text as email, first_name as "firstName",
                  utm_source as "utmSource", status
           from leads where status = $1 order by created_at desc limit 30`,
          [status],
        ),
      ),
    ),
    db().query<{ status: string; n: number }>(`select status, count(*)::int as n from leads group by status`),
  ]);
  const countOf = (s: StatusId) => counts.rows.find((c) => c.status === s)?.n ?? 0;
  return {
    columns: PIPELINE_STAGES.map((status, i) => ({ status, cards: cards[i].rows, count: countOf(status) })),
    unsubscribed: countOf('unsubscribed'),
  };
}

export async function getLead(id: string): Promise<(LeadRow & { events: EventRow[] }) | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [lead, events] = await Promise.all([
    db().query<LeadRow>(`select ${LEAD_COLUMNS} from leads where id = $1`, [id]),
    db().query<EventRow>(
      `select id, created_at as "createdAt", type, detail, from_status as "fromStatus", to_status as "toStatus"
       from lead_events where lead_id = $1 order by created_at desc`,
      [id],
    ),
  ]);
  if (!lead.rows[0]) return null;
  return { ...lead.rows[0], events: events.rows };
}

export type EmailSendRow = {
  id: string;
  createdAt: Date;
  sequence: string;
  step: number;
  status: string;
  error: string | null;
};

/** Follow-up emails for one lead, oldest first. null if the email_sends table doesn't exist yet. */
export async function getEmailSends(leadId: string): Promise<EmailSendRow[] | null> {
  if (!/^[0-9a-f-]{36}$/i.test(leadId)) return [];
  try {
    const res = await db().query<EmailSendRow>(
      `select id, created_at as "createdAt", sequence, step, status, error
       from email_sends where lead_id = $1 order by created_at`,
      [leadId],
    );
    return res.rows;
  } catch (err) {
    if ((err as { code?: string }).code === '42P01') return null; // undefined_table: SQL not run yet
    throw err;
  }
}

export type SourceRow = {
  source: string;
  total: number;
  byStatus: Record<StatusId, number>;
  trialRate: number; // share now in trial or paying
  paidRate: number; // share now paying
};

/** Leads by source with how far each source's leads have got. */
export async function sourceReport(rangeId: string | undefined) {
  const since = sinceFor(rangeId);
  const res = await db().query<{ source: string; status: string; n: number }>(
    `select utm_source as source, status, count(*)::int as n from leads
     ${since ? 'where created_at >= $1' : ''} group by utm_source, status`,
    since ? [since] : [],
  );

  const map = new Map<string, SourceRow>();
  for (const g of res.rows) {
    const row =
      map.get(g.source) ??
      ({
        source: g.source,
        total: 0,
        byStatus: Object.fromEntries(STATUS_IDS.map((s) => [s, 0])) as Record<StatusId, number>,
        trialRate: 0,
        paidRate: 0,
      } satisfies SourceRow);
    if (isStatus(g.status)) row.byStatus[g.status] += g.n;
    row.total += g.n;
    map.set(g.source, row);
  }

  const rows = [...map.values()].map((r) => ({
    ...r,
    trialRate: r.total ? (r.byStatus.trial_started + r.byStatus.subscribed) / r.total : 0,
    paidRate: r.total ? r.byStatus.subscribed / r.total : 0,
  }));
  rows.sort((a, b) => b.total - a.total);

  const totals = rows.reduce(
    (t, r) => {
      t.total += r.total;
      t.trial += r.byStatus.trial_started + r.byStatus.subscribed;
      t.paid += r.byStatus.subscribed;
      return t;
    },
    { total: 0, trial: 0, paid: 0 },
  );
  return { rows, totals };
}

/** Top campaigns (source + campaign) in the range. */
export async function campaignReport(rangeId: string | undefined) {
  const since = sinceFor(rangeId);
  const res = await db().query<{ source: string; campaign: string; count: number }>(
    `select utm_source as source, coalesce(utm_campaign, '(none)') as campaign, count(*)::int as count
     from leads ${since ? 'where created_at >= $1' : ''}
     group by 1, 2 order by count desc, source limit 15`,
    since ? [since] : [],
  );
  return res.rows;
}

/** Leads per week (Monday to Sunday, UTC) for the last 12 weeks, including empty weeks. */
export async function weeklyLeads() {
  const res = await db().query<{ week: Date; count: number }>(
    `with weeks as (
       select generate_series(
         date_trunc('week', (now() at time zone 'utc') - interval '12 weeks'),
         date_trunc('week', now() at time zone 'utc'),
         interval '1 week'
       ) as week
     )
     select (w.week at time zone 'utc') as week, count(l.id)::int as count
     from weeks w
     left join leads l
       on date_trunc('week', l.created_at at time zone 'utc') = w.week
     group by w.week order by w.week`,
  );
  return res.rows;
}
