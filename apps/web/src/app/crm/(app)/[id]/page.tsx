import { Suspense } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { addNote } from '@/lib/crm/actions';
import { requireCrm } from '@/lib/crm/auth';
import { getLead } from '@/lib/crm/queries';
import { StatusForm, StatusPill, fmtDateTime } from '../../ui';
import styles from '../../crm.module.css';

type Props = { params: Promise<{ id: string }> };

export default function LeadPage(props: Props) {
  return (
    <Suspense fallback={<p className={styles.muted}>Loading lead…</p>}>
      <Lead {...props} />
    </Suspense>
  );
}

async function Lead({ params }: Props) {
  await requireCrm();
  const { id } = await params;
  const lead = await getLead(id);
  if (!lead) notFound();

  const facts: [string, string | null][] = [
    ['Email', lead.email],
    ['Signed up', fmtDateTime(lead.createdAt)],
    ['Life event', lead.lifeEvent.replace(/_/g, ' ')],
    ['Lead magnet', lead.leadMagnet],
    ['Email consent', lead.consentEmail ? 'Yes' : 'No'],
    ['Source', lead.utmSource],
    ['Medium', lead.utmMedium],
    ['Campaign', lead.utmCampaign],
    ['Content', lead.utmContent],
    ['Term', lead.utmTerm],
    ['Came from', lead.referrer],
    ['Landing page', lead.landingPage],
    ['Google click ID', lead.gclid],
    ['Facebook click ID', lead.fbclid],
  ];

  return (
    <>
      <Link href="/crm" className={styles.back}>
        ← All leads
      </Link>
      <div className={styles.head}>
        <div>
          <h1 className={styles.title}>{lead.firstName || lead.email}</h1>
          <p className={styles.subtitle}>
            <StatusPill status={lead.status} /> &nbsp;from {lead.utmSource}
          </p>
        </div>
      </div>

      <div className={styles.detail}>
        <div>
          <section className={styles.panel} aria-labelledby="status-h">
            <h2 id="status-h">Status</h2>
            <StatusForm leadId={lead.id} status={lead.status} button="Update status" />
          </section>

          <section className={styles.panel} aria-labelledby="details-h">
            <h2 id="details-h">Details</h2>
            <dl className={styles.facts}>
              {facts
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} style={{ display: 'contents' }}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
            </dl>
          </section>
        </div>

        <div>
          <section className={styles.panel} aria-labelledby="note-h">
            <h2 id="note-h">Add a note</h2>
            <form action={addNote} className={styles.noteForm}>
              <input type="hidden" name="leadId" value={lead.id} />
              <label htmlFor="note" className={styles.label} style={{ position: 'absolute', left: -9999 }}>
                Note
              </label>
              <textarea
                id="note"
                name="note"
                className={styles.textarea}
                placeholder="What happened? e.g. Replied to day-3 email, asked about mentor matching for co-parenting."
                maxLength={5000}
                required
              />
              <button type="submit" className={styles.btn}>
                Add note
              </button>
            </form>
          </section>

          <section className={styles.panel} aria-labelledby="history-h">
            <h2 id="history-h">History</h2>
            <ol className={styles.timeline}>
              {lead.events.map((e) => (
                <li key={e.id} className={e.type === 'note' ? styles.t_note : undefined}>
                  <span className={styles.when}>
                    {fmtDateTime(e.createdAt)} · {e.type === 'note' ? 'Note' : 'Status changed'}
                  </span>
                  <p className={styles.what}>{e.detail}</p>
                </li>
              ))}
              <li>
                <span className={styles.when}>{fmtDateTime(lead.createdAt)} · Signed up</span>
                <p className={styles.what}>
                  Downloaded the guide from {lead.utmSource}
                  {lead.utmCampaign ? ` (${lead.utmCampaign})` : ''}.
                </p>
              </li>
            </ol>
          </section>
        </div>
      </div>
    </>
  );
}
