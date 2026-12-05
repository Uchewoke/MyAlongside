// Settings for every email the site sends. Server-only: none of these are NEXT_PUBLIC_.

/** Public address of the site, used in links inside emails. */
export const SITE_URL = (process.env.SITE_URL || 'https://www.myalongside.com').replace(/\/+$/, '');

/** Only the live site may email real leads. Previews and local runs use the test allowlist. */
export const IS_PRODUCTION = process.env.VERCEL_ENV === 'production';

/** Most emails sent in any 24 hours. Resend's free tier allows 100 a day. */
export function dailyCap(): number {
  const n = Number(process.env.EMAIL_DAILY_CAP);
  return Number.isInteger(n) && n > 0 ? n : 90;
}

/**
 * Outside production, emails only go to these addresses (comma-separated
 * EMAIL_TEST_ALLOWLIST). With no allowlist, previews and local runs send nothing.
 */
export function testAllowlist(): string[] {
  return (process.env.EMAIL_TEST_ALLOWLIST || '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

export function mayEmail(address: string): boolean {
  return IS_PRODUCTION || testAllowlist().includes(address.trim().toLowerCase());
}

/**
 * What's missing before any marketing email may go out, or null when ready.
 * Checked before a send is recorded, so a setup gap never uses up a lead's email.
 */
export function emailConfigError(): string | null {
  if (!process.env.RESEND_API_KEY) return 'RESEND_API_KEY is not set.';
  if (!process.env.EMAIL_FROM) return 'EMAIL_FROM is not set.';
  if (!process.env.COMPANY_POSTAL_ADDRESS) return 'COMPANY_POSTAL_ADDRESS is not set (required by CAN-SPAM).';
  const s = process.env.UNSUBSCRIBE_SECRET;
  if (!s || s.length < 32) return 'UNSUBSCRIBE_SECRET must be set (32+ characters).';
  return null;
}
