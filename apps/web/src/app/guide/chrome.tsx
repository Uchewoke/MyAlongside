// Header and footer for the guide pages.
// If your root layout already shows your site's navbar and footer, you can remove
// <SiteHeader /> and <SiteFooter /> from page.tsx and thank-you/page.tsx,
// but keep the safety line from the footer somewhere on both pages.
import Link from 'next/link';
import styles from './guide.module.css';

function Logo() {
  return (
    <svg width="30" height="22" viewBox="0 0 30 22" aria-hidden="true">
      <path d="M2 20 C 9 18, 14 8, 28 3" stroke="#F4C66B" strokeWidth="3" fill="none" strokeLinecap="round" />
      <path d="M2 14 C 8 12, 12 4, 22 1.5" stroke="#fff" strokeOpacity=".6" strokeWidth="3" fill="none" strokeLinecap="round" />
    </svg>
  );
}

export function SiteHeader() {
  return (
    <header className={styles.siteHead}>
      <div className={`${styles.wrap} ${styles.headRow}`}>
        <Link className={styles.logo} href="/" aria-label="MyAlongside home">
          <Logo />
          MyAlongside
        </Link>
        <a className={styles.crisis} href="tel:988">
          In crisis? Call or text <strong>988</strong>
        </a>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className={styles.siteFoot}>
      <div className={styles.wrap}>
        <p className={styles.safety}>
          MyAlongside is peer support from people with lived experience. It isn&apos;t therapy, medical or legal
          advice, or a substitute for professional care. If you&apos;re in crisis or thinking about harming yourself,
          call or text{' '}
          <a href="tel:988">
            <strong>988</strong>
          </a>{' '}
          (Suicide &amp; Crisis Lifeline) or call 911.
        </p>
        <nav aria-label="Legal" className={styles.footNav}>
          <Link href="/legal/privacy">Privacy</Link>
          <Link href="/legal/terms">Terms</Link>
          <span>&copy; MyAlongside</span>
        </nav>
      </div>
    </footer>
  );
}
