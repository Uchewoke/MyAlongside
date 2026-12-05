// Password gate for the CRM.
// One password (CRM_PASSWORD) unlocks /crm for 7 days in that browser.
// The cookie is signed with CRM_SESSION_SECRET, so it can't be forged or edited.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

const COOKIE = 'crm_session';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function secret(): string | null {
  const s = process.env.CRM_SESSION_SECRET;
  return s && s.length >= 32 ? s : null;
}

export function crmConfigured(): boolean {
  const pw = process.env.CRM_PASSWORD;
  return !!pw && pw.length >= 12 && !!secret();
}

function sign(value: string): string {
  return createHmac('sha256', secret()!).update(value).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function passwordMatches(input: string): boolean {
  if (!crmConfigured()) return false;
  // Compare hashes so the check takes the same time whatever was typed
  const h = (v: string) => createHmac('sha256', secret()!).update(v).digest('hex');
  return safeEqual(h(input), h(process.env.CRM_PASSWORD!));
}

export async function startSession(): Promise<void> {
  const expires = Date.now() + SEVEN_DAYS_MS;
  const value = `${expires}.${sign(`crm:${expires}`)}`;
  (await cookies()).set(COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/crm',
    expires: new Date(expires),
  });
}

export async function endSession(): Promise<void> {
  (await cookies()).set(COOKIE, '', { path: '/crm', maxAge: 0 });
}

export async function isCrmSignedIn(): Promise<boolean> {
  // Read the cookie first: this also tells Next.js the page must never be pre-built
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!crmConfigured()) return false;
  if (!raw) return false;
  const [expires, sig] = raw.split('.');
  if (!expires || !sig || Number(expires) < Date.now()) return false;
  return safeEqual(sig, sign(`crm:${expires}`));
}

/** Call at the top of every CRM page, action and download. */
export async function requireCrm(): Promise<void> {
  if (!(await isCrmSignedIn())) redirect('/crm/login');
}
