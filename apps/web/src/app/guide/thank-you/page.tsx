import type { Metadata } from 'next';
import ThankYouContent from './ThankYouContent';
import { SiteHeader, SiteFooter } from '../chrome';

export const metadata: Metadata = {
  title: 'Your guide is ready | MyAlongside',
  robots: { index: false, follow: false },
};

export default function ThankYouPage() {
  return (
    <>
      <SiteHeader />
      <ThankYouContent />
      <SiteFooter />
    </>
  );
}
