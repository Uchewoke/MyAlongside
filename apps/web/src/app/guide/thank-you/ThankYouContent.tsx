'use client';

import { useEffect, useSyncExternalStore } from 'react';
import styles from '../guide.module.css';

const GUIDE_PDF = '/downloads/the-first-30-days-myalongside.pdf';
const SIGNUP_PATH = '/signup'; // ← your app's sign-up page
const LIFE_EVENT = 'divorce_separation';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

type StoredLead = { first_name?: string; tracked?: boolean } | null;

function readLead(): StoredLead {
  try {
    return JSON.parse(sessionStorage.getItem('ma_lead') || 'null');
  } catch {
    return null;
  }
}

/** First name from the form, kept only in this browser tab. */
function getFirstName(): string {
  return readLead()?.first_name ?? '';
}

/** Sign-up link that carries the original UTM tags, so trials are credited to the right channel. */
function getTrialHref(): string {
  let attr: Record<string, string> | null = null;
  try {
    attr = JSON.parse(localStorage.getItem('ma_attr') || 'null');
  } catch {}
  const params = new URLSearchParams();
  ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].forEach((k) => {
    if (attr?.[k]) params.set(k, attr[k]);
  });
  params.set('life_event', LIFE_EVENT);
  params.set('from', 'guide_thank_you');
  return `${SIGNUP_PATH}?${params.toString()}`;
}

const DEFAULT_TRIAL_HREF = `${SIGNUP_PATH}?life_event=${LIFE_EVENT}&from=guide_thank_you`;
const noSubscribe = () => () => {};

export default function ThankYouContent() {
  // Browser-only values, read safely without a server/browser mismatch
  const firstName = useSyncExternalStore(noSubscribe, getFirstName, () => '');
  const trialHref = useSyncExternalStore(noSubscribe, getTrialHref, () => DEFAULT_TRIAL_HREF);

  // Google Analytics conversion: once per lead, never on refresh, no personal details sent
  useEffect(() => {
    const lead = readLead();
    if (!lead || lead.tracked) return;
    window.dataLayer = window.dataLayer || [];
    window.gtag =
      window.gtag ||
      function () {
        // eslint-disable-next-line prefer-rest-params
        window.dataLayer!.push(arguments);
      };
    window.gtag('event', 'generate_lead', { lead_source: 'guide_optin' });
    try {
      sessionStorage.setItem('ma_lead', JSON.stringify({ ...lead, tracked: true }));
    } catch {}
  }, []);

  return (
    <main>
      <section className={styles.done} aria-labelledby="done-title">
        <div className={styles.narrow}>
          <h1 id="done-title" className={styles.doneTitle}>
            Your guide is ready{firstName ? `, ${firstName}` : ''}.
          </h1>
          <p>Download it now and keep it on your phone. Start with Week 1. The rest can wait.</p>
          <a className={`${styles.btn} ${styles.btnAuto}`} href={GUIDE_PDF} download>
            Download the guide (PDF)
          </a>
        </div>
      </section>

      <section className={styles.next} aria-labelledby="next-title">
        <div className={styles.narrow}>
          <div className={styles.nextBox}>
            <h2 id="next-title">When you want to talk, someone&apos;s here</h2>
            <p>
              MyAlongside matches you with a mentor who has been through a divorce or separation. They know what this
              month feels like.
            </p>
            <ul>
              <li>Usually matched within minutes</li>
              <li>Stay anonymous, and switch mentors anytime</li>
              <li>Every mentor is screened and trained</li>
            </ul>
            <a className={`${styles.btn} ${styles.btnQuiet}`} href={trialHref} id="trial-btn">
              Start your free 30 days
            </a>
            <p className={styles.fine}>No card needed. $5.99 a month after the trial if you stay. Cancel anytime.</p>
          </div>
        </div>
      </section>
    </main>
  );
}
