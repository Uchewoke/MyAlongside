import { Suspense } from 'react';
import Link from 'next/link';
import { requireCrm } from '@/lib/crm/auth';
import { RANGES, campaignReport, sourceReport, weeklyLeads } from '@/lib/crm/queries';
import { pct, readParams } from '../../ui';
import styles from '../../crm.module.css';

type Props = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default function ReportsPage(props: Props) {
  return (
    <Suspense fallback={<p className={styles.muted}>Loading reports…</p>}>
      <Reports {...props} />
    </Suspense>
  );
}

function Rate({ value }: { value: number }) {
  return (
    <span className={styles.rateCell}>
      {pct(value)}
      <span className={styles.rateTrack} aria-hidden="true">
        <span className={styles.rateFill} style={{ width: pct(value), display: 'block' }} />
      </span>
    </span>
  );
}

async function Reports({ searchParams }: Props) {
  await requireCrm();
  const p = await readParams(searchParams);
  const range = RANGES.some((r) => r.id === p.range) ? p.range : '30';
  const [{ rows, totals }, campaigns, weeks] = await Promise.all([
    sourceReport(range),
    campaignReport(range),
    weeklyLeads(),
  ]);
  const maxWeek = Math.max(1, ...weeks.map((w) => w.count));
  const weekLabel = (d: Date) =>
    new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric', timeZone: 'UTC' }).format(d);

  return (
    <>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>Reports</h1>
          <p className={styles.subtitle}>Which channels bring leads, and which of those leads go on to try and pay.</p>
        </div>
        <nav className={styles.ranges} aria-label="Date range">
          {RANGES.map((r) => (
            <Link
              key={r.id}
              href={`/crm/reports?range=${r.id}`}
              className={`${styles.rangeLink} ${r.id === range ? styles.rangeActive : ''}`}
              aria-current={r.id === range ? 'page' : undefined}
            >
              {r.label}
            </Link>
          ))}
        </nav>
      </div>

      <div className={styles.summary}>
        <div className={styles.stat}>
          <div className={styles.statValue}>{totals.total}</div>
          <p className={styles.statLabel}>New leads</p>
        </div>
        <div className={styles.stat}>
          <div className={styles.statValue}>
            {totals.trial}{' '}
            <span className={styles.muted} style={{ fontSize: '1rem' }}>
              ({pct(totals.total ? totals.trial / totals.total : 0)})
            </span>
          </div>
          <p className={styles.statLabel}>Started a free trial</p>
        </div>
        <div className={styles.stat}>
          <div className={styles.statValue}>
            {totals.paid}{' '}
            <span className={styles.muted} style={{ fontSize: '1rem' }}>
              ({pct(totals.total ? totals.paid / totals.total : 0)})
            </span>
          </div>
          <p className={styles.statLabel}>Now paying</p>
        </div>
      </div>

      <h2 className={styles.sectionTitle}>By source</h2>
      <p className={styles.sectionHint}>
        Leads who signed up in this period, by where they came from, and how far they&apos;ve got so far.
      </p>
      {rows.length === 0 ? (
        <div className={styles.empty}>
          <strong>No leads in this period.</strong>Pick a longer range above.
        </div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Source</th>
                <th className={styles.num}>Leads</th>
                <th className={styles.num}>New</th>
                <th className={styles.num}>Nurturing</th>
                <th className={styles.num}>Trial</th>
                <th className={styles.num}>Paying</th>
                <th className={styles.num}>Unsubscribed</th>
                <th className={styles.num}>Trial rate</th>
                <th className={styles.num}>Paid rate</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.source}>
                  <td>
                    <Link
                      className={styles.leadName}
                      href={`/crm?source=${encodeURIComponent(r.source)}&range=${range}`}
                    >
                      {r.source}
                    </Link>
                  </td>
                  <td className={styles.num}>
                    <strong>{r.total}</strong>
                  </td>
                  <td className={styles.num}>{r.byStatus.new}</td>
                  <td className={styles.num}>{r.byStatus.nurturing}</td>
                  <td className={styles.num}>{r.byStatus.trial_started}</td>
                  <td className={styles.num}>{r.byStatus.subscribed}</td>
                  <td className={styles.num}>{r.byStatus.unsubscribed}</td>
                  <td className={styles.num}>
                    <Rate value={r.trialRate} />
                  </td>
                  <td className={styles.num}>
                    <Rate value={r.paidRate} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className={styles.sectionTitle}>Leads per week</h2>
      <p className={styles.sectionHint}>Last 12 weeks, Monday to Sunday.</p>
      <div
        className={styles.bars}
        role="img"
        aria-label={`Leads per week: ${weeks.map((w) => `${weekLabel(w.week)}: ${w.count}`).join(', ')}`}
      >
        {weeks.map((w) => (
          <div key={w.week.toISOString()} className={styles.barCol}>
            <span className={styles.barValue}>{w.count || ''}</span>
            <span className={styles.barFill} style={{ height: `${(w.count / maxWeek) * 85}%` }} />
          </div>
        ))}
      </div>
      <div className={styles.barLabels} aria-hidden="true">
        {weeks.map((w) => (
          <span key={w.week.toISOString()}>{weekLabel(w.week)}</span>
        ))}
      </div>

      <h2 className={styles.sectionTitle}>Top campaigns</h2>
      <p className={styles.sectionHint}>The utm_campaign tags that brought the most leads in this period.</p>
      {campaigns.length === 0 ? (
        <div className={styles.empty}>
          <strong>No campaigns yet.</strong>Add utm_campaign to the links you share.
        </div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table} style={{ minWidth: '28rem' }}>
            <thead>
              <tr>
                <th>Campaign</th>
                <th>Source</th>
                <th className={styles.num}>Leads</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => (
                <tr key={`${c.source}|${c.campaign}`}>
                  <td>{c.campaign}</td>
                  <td className={styles.muted}>{c.source}</td>
                  <td className={styles.num}>{c.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
