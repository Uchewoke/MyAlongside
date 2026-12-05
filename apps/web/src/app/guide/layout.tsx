import type { ReactNode } from 'react';
import Script from 'next/script';
import localFont from 'next/font/local';
import styles from './guide.module.css';

// Self-hosted font: no request to Google Fonts.
const atkinson = localFont({
  src: [
    { path: './fonts/atkinson-hyperlegible-next-latin-400-normal.woff2', weight: '400' },
    { path: './fonts/atkinson-hyperlegible-next-latin-700-normal.woff2', weight: '700' },
    { path: './fonts/atkinson-hyperlegible-next-latin-800-normal.woff2', weight: '800' },
  ],
  display: 'swap',
});

// Set NEXT_PUBLIC_GA_ID in Vercel → Settings → Environment Variables (e.g. G-AB12CD34EF).
// If your root layout already loads Google Analytics, delete the two <Script> tags below.
const GA_ID = process.env.NEXT_PUBLIC_GA_ID;

export default function GuideLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`${atkinson.className} ${styles.page}`}>
      {GA_ID && (
        <>
          <Script src={`https://www.googletagmanager.com/gtag/js?id=${GA_ID}`} strategy="afterInteractive" />
          <Script id="ga4-init" strategy="afterInteractive">
            {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;gtag('js',new Date());gtag('config','${GA_ID}');`}
          </Script>
        </>
      )}
      {children}
    </div>
  );
}
