import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { signIn } from '@/lib/crm/actions';
import { crmConfigured, isCrmSignedIn } from '@/lib/crm/auth';
import { readParams } from '../ui';
import styles from '../crm.module.css';

type Props = { searchParams?: Promise<Record<string, string | string[] | undefined>> };

export default function LoginPage(props: Props) {
  return (
    <Suspense>
      <Login {...props} />
    </Suspense>
  );
}

async function Login({ searchParams }: Props) {
  if (await isCrmSignedIn()) redirect('/crm');
  const params = await readParams(searchParams);
  const configured = crmConfigured();

  return (
    <div className={styles.loginWrap}>
      <div className={styles.loginCard}>
        <h1>MyAlongside CRM</h1>
        <p className={styles.subtitle} style={{ marginBottom: '1.25rem' }}>
          Enter the CRM password to see your leads.
        </p>

        {!configured ? (
          <p className={styles.error}>
            The CRM isn&apos;t set up yet. In Vercel, add CRM_PASSWORD (12+ characters) and CRM_SESSION_SECRET (32+
            characters) under Settings → Environment Variables, then redeploy.
          </p>
        ) : (
          <form action={signIn}>
            {params.error && <p className={styles.error}>That password didn&apos;t match. Try again.</p>}
            <label className={styles.label} htmlFor="password">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              autoFocus
              className={styles.input}
            />
            <button type="submit" className={styles.btn}>
              Sign in
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
