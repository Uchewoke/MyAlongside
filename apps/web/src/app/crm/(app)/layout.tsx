import Link from 'next/link';
import { Suspense, type ReactNode } from 'react';
import { signOut } from '@/lib/crm/actions';
import { requireCrm } from '@/lib/crm/auth';
import Nav from '../Nav';
import styles from '../crm.module.css';

// Nothing inside /crm renders until the password session is checked. The check
// runs before any HTML is sent, so signed-out visitors get a real 307 redirect.
// (The handoff wrapped this in <Suspense> for Next 16 `cacheComponents`; on
// Next 15 that turns the redirect into a 200 with a meta refresh.)
export default async function CrmAppLayout({ children }: { children: ReactNode }) {
  await requireCrm();
  return (
    <>
      <header className={styles.bar}>
        <div className={`${styles.container} ${styles.barRow}`}>
          <Link href="/crm" className={styles.brand}>
            MyAlongside <span>CRM</span>
          </Link>
          <Suspense
            fallback={
              <nav className={styles.nav} aria-label="CRM">
                <Link href="/crm" className={styles.navLink}>
                  Leads
                </Link>
                <Link href="/crm/pipeline" className={styles.navLink}>
                  Pipeline
                </Link>
                <Link href="/crm/reports" className={styles.navLink}>
                  Reports
                </Link>
              </nav>
            }
          >
            <Nav />
          </Suspense>
          <form action={signOut}>
            <button type="submit" className={styles.signOut}>
              Sign out
            </button>
          </form>
        </div>
      </header>
      <main className={`${styles.container} ${styles.main}`}>{children}</main>
    </>
  );
}
