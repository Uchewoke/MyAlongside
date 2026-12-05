import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import styles from './crm.module.css';

export const metadata: Metadata = {
  title: 'Leads | MyAlongside CRM',
  robots: { index: false, follow: false },
};

export default function CrmRootLayout({ children }: { children: ReactNode }) {
  return <div className={styles.shell}>{children}</div>;
}
