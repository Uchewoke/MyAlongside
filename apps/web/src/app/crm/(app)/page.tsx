import { Suspense } from 'react';
import Link from 'next/link';
import { requireCrm } from '@/lib/crm/auth';
import { RANGES, listLeads, listSources } from '@/lib/crm/queries';
import { STATUSES } from '@/lib/crm/statuses';
import { StatusPill, fmtDate, readParams } from '../ui';
import styles from '../crm.module.css';

type Props = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default function LeadsPage(props: Props) {
  return (
    <Suspense fallback={<p className={styles.muted}>Loading leads…</p>}>
      <Leads {...props} />
    </Suspense>
  );
}

async function Leads({ searchParams }: Props) {
  await requireCrm();
  const p = await readParams(searchParams);
  const filters = { q: p.q, status: p.status, source: p.source, range: p.range ?? 'all', page: Number(p.page) || 1 };
  const [{ rows, total, page, pages }, sources] = await Promise.all([listLeads(filters), listSources()]);

  const filtered = !!(p.q || p.status || p.source || (p.range && p.range !== 'all'));
  const qs = (extra: Record<string, string | number>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...p, ...extra })) if (v !== '' && v !== undefined) u.set(k, String(v));
    return `?${u.toString()}`;
  };
  const exportParams = new URLSearchParams();
  for (const k of ['q', 'status', 'source', 'range']) if (p[k]) exportParams.set(k, p[k]);
  const exportHref = `/crm/export?${exportParams.toString()}`;

  return (
    <>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>Leads</h1>
          <p className={styles.subtitle}>
            {total} {total === 1 ? 'lead' : 'leads'}
            {filtered ? ' match these filters' : ' in total'}
          </p>
        </div>
        <a className={`${styles.btn} ${styles.btnGhost}`} href={exportHref}>
          Download CSV
        </a>
      </div>

      <form className={styles.filters} method="get">
        <div style={{ flex: '1 1 16rem' }}>
          <label className={styles.label} htmlFor="q">
            Search
          </label>
          <input
            id="q"
            name="q"
            defaultValue={p.q}
            placeholder="Name, email or campaign"
            className={styles.input}
            style={{ width: '100%' }}
          />
        </div>
        <div>
          <label className={styles.label} htmlFor="status">
            Status
          </label>
          <select id="status" name="status" defaultValue={p.status ?? ''} className={styles.select}>
            <option value="">Any status</option>
            {STATUSES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={styles.label} htmlFor="source">
            Source
          </label>
          <select id="source" name="source" defaultValue={p.source ?? ''} className={styles.select}>
            <option value="">Any source</option>
            {sources.map((s) => (
              <option key={s.source} value={s.source}>
                {s.source} ({s.count})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={styles.label} htmlFor="range">
            Signed up
          </label>
          <select id="range" name="range" defaultValue={p.range ?? 'all'} className={styles.select}>
            {RANGES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className={styles.btn}>
          Apply filters
        </button>
        {filtered && (
          <Link href="/crm" className={styles.clear}>
            Clear
          </Link>
        )}
      </form>

      {rows.length === 0 ? (
        <div className={styles.empty}>
          {filtered ? (
            <>
              <strong>No leads match these filters.</strong>
              <Link href="/crm">Clear filters</Link> to see everyone.
            </>
          ) : (
            <>
              <strong>No leads yet.</strong>
              Share myalongside.com/guide with a UTM tag and your first lead will show up here.
            </>
          )}
        </div>
      ) : (
        <>
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Source</th>
                  <th>Campaign</th>
                  <th>Signed up</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <Link href={`/crm/${l.id}`} className={styles.leadName}>
                        {l.firstName || '(no name)'}
                      </Link>
                    </td>
                    <td>{l.email}</td>
                    <td>
                      <StatusPill status={l.status} />
                    </td>
                    <td>
                      {l.utmSource}
                      {l.utmMedium && <span className={styles.muted}> / {l.utmMedium}</span>}
                    </td>
                    <td className={styles.muted}>{l.utmCampaign ?? '—'}</td>
                    <td className={styles.muted}>{fmtDate(l.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <div className={styles.pager}>
              <span>
                Page {page} of {pages}
              </span>
              <div>
                {page > 1 && (
                  <Link className={`${styles.btn} ${styles.btnGhost} ${styles.btnSmall}`} href={qs({ page: page - 1 })}>
                    Previous
                  </Link>
                )}
                {page < pages && (
                  <Link className={`${styles.btn} ${styles.btnGhost} ${styles.btnSmall}`} href={qs({ page: page + 1 })}>
                    Next
                  </Link>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
