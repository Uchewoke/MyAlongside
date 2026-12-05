'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import styles from './crm.module.css';

const LINKS = [
  { href: '/crm', label: 'Leads' },
  { href: '/crm/pipeline', label: 'Pipeline' },
  { href: '/crm/reports', label: 'Reports' },
];

export default function Nav() {
  const path = usePathname();
  const isActive = (href: string) =>
    href === '/crm' ? path === '/crm' || /^\/crm\/[0-9a-f-]{36}/i.test(path) : path.startsWith(href);
  return (
    <nav className={styles.nav} aria-label="CRM">
      {LINKS.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className={`${styles.navLink} ${isActive(l.href) ? styles.navActive : ''}`}
          aria-current={isActive(l.href) ? 'page' : undefined}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
