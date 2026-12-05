import { Suspense } from 'react';
import Link from 'next/link';
import { requireCrm } from '@/lib/crm/auth';
import { pipeline } from '@/lib/crm/queries';
import { STATUSES } from '@/lib/crm/statuses';
import { StatusForm, fmtDate } from '../../ui';
import styles from '../../crm.module.css';

export default function PipelinePage() {
  return (
    <Suspense fallback={<p className={styles.muted}>Loading pipeline…</p>}>
      <Pipeline />
    </Suspense>
  );
}

async function Pipeline() {
  await requireCrm();
  const { columns, unsubscribed } = await pipeline();

  return (
    <>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>Pipeline</h1>
          <p className={styles.subtitle}>Where every lead is, from guide download to paying member.</p>
        </div>
      </div>

      <div className={styles.board}>
        {columns.map((col) => {
          const meta = STATUSES.find((s) => s.id === col.status)!;
          return (
            <section key={col.status} className={styles.column} aria-labelledby={`col-${col.status}`}>
              <div className={styles.colHead}>
                <h2 id={`col-${col.status}`}>{meta.label}</h2>
                <span className={styles.colCount}>{col.count}</span>
              </div>
              <p className={styles.colHint}>{meta.hint}</p>
              {col.cards.length === 0 && <p className={styles.more}>No one here yet.</p>}
              {col.cards.map((l) => (
                <article key={l.id} className={styles.card}>
                  <Link href={`/crm/${l.id}`} title={l.email}>
                    {l.firstName || l.email}
                  </Link>
                  <p className={styles.cardMeta}>
                    {l.utmSource} · {fmtDate(l.createdAt)}
                  </p>
                  <StatusForm leadId={l.id} status={l.status} compact />
                </article>
              ))}
              {col.count > col.cards.length && (
                <p className={styles.more}>
                  <Link href={`/crm?status=${col.status}`}>See all {col.count}</Link>
                </p>
              )}
            </section>
          );
        })}
      </div>

      <p className={styles.boardNote}>
        {unsubscribed} unsubscribed {unsubscribed === 1 ? 'lead' : 'leads'} hidden.{' '}
        {unsubscribed > 0 && <Link href="/crm?status=unsubscribed">Show them</Link>}
      </p>
    </>
  );
}
