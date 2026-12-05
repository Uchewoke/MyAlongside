'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import styles from './guide.module.css';

const LIFE_EVENT = 'divorce_separation';
const LEAD_MAGNET = 'first-30-days-separation';
const CONSENT_TEXT =
  'Free, no card needed. By getting the guide you agree to occasional emails from MyAlongside. Unsubscribe anytime.';

const ATTR_KEY = 'ma_attr';
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid'];
const NINETY_DAYS = 90 * 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type Attribution = Record<string, string | number | null>;

/** Remember where this visitor first came from (kept 90 days in their browser). */
function captureAttribution(): Attribution {
  let stored: Attribution | null = null;
  try {
    const s = JSON.parse(localStorage.getItem(ATTR_KEY) || 'null');
    if (s && Date.now() - s.ts < NINETY_DAYS) stored = s;
  } catch {}

  const params = new URLSearchParams(window.location.search);
  const fresh: Attribution = {};
  UTM_KEYS.forEach((k) => {
    const v = params.get(k);
    if (v) fresh[k] = v.slice(0, 300);
  });

  const here = {
    referrer: document.referrer || null,
    landing_page: window.location.origin + window.location.pathname,
  };

  if (!stored && Object.keys(fresh).length) {
    stored = { ...fresh, ...here, ts: Date.now() };
    try {
      localStorage.setItem(ATTR_KEY, JSON.stringify(stored));
    } catch {}
  }
  return stored ?? here;
}

export default function GuideForm() {
  const router = useRouter();
  const attribution = useRef<Attribution>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [badField, setBadField] = useState<'name' | 'email' | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    attribution.current = captureAttribution();
  }, []);

  function fail(message: string, field: 'name' | 'email' | null) {
    setError(message);
    setBadField(field);
    if (field === 'name') nameRef.current?.focus();
    if (field === 'email') emailRef.current?.focus();
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const firstName = String(form.get('first_name') || '').trim();
    const email = String(form.get('email') || '').trim();

    if (!firstName) return fail('Enter your first name.', 'name');
    if (!EMAIL_PATTERN.test(email)) return fail('Enter an email address like name@example.com.', 'email');
    fail('', null);

    const attr = { ...attribution.current };
    delete attr.ts;
    setSending(true);
    try {
      const res = await fetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...attr,
          first_name: firstName,
          email,
          company: String(form.get('company') || ''), // honeypot: stays empty for real people
          life_event: LIFE_EVENT,
          lead_magnet: LEAD_MAGNET,
          consent_email: true,
          consent_text: CONSENT_TEXT,
        }),
      });
      if (res.status === 400) throw new Error('invalid');
      if (!res.ok) throw new Error('server');

      try {
        sessionStorage.setItem('ma_lead', JSON.stringify({ first_name: firstName, tracked: false }));
      } catch {}
      router.push('/guide/thank-you');
    } catch (err) {
      setSending(false);
      if (err instanceof Error && err.message === 'invalid') {
        fail('That email address didn’t work. Check it and try again.', 'email');
      } else {
        fail('We couldn’t send your request. Check your connection and try again.', null);
      }
    }
  }

  return (
    <div className={styles.card} id="get-guide">
      <h2>Get the free guide</h2>
      <p className={styles.sub}>
        The First 30 Days: a week-by-week guide for getting through a divorce or separation. Instant download.
      </p>
      <form onSubmit={onSubmit} noValidate>
        <div className={styles.field}>
          <label htmlFor="first_name">First name</label>
          <input
            ref={nameRef}
            id="first_name"
            name="first_name"
            type="text"
            autoComplete="given-name"
            maxLength={80}
            required
            aria-invalid={badField === 'name' || undefined}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor="email">Email</label>
          <input
            ref={emailRef}
            id="email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            required
            aria-describedby="form-error"
            aria-invalid={badField === 'email' || undefined}
          />
        </div>
        <div className={styles.hp} aria-hidden="true">
          <label htmlFor="company">Company</label>
          <input id="company" name="company" type="text" tabIndex={-1} autoComplete="off" />
        </div>
        <button className={styles.btn} type="submit" disabled={sending}>
          {sending ? 'Sending…' : 'Send me the guide'}
        </button>
        <p className={styles.formError} id="form-error" role="alert" aria-live="polite">
          {error}
        </p>
        <p className={styles.fine}>{CONSENT_TEXT}</p>
      </form>
    </div>
  );
}
