// Shared lead rules: used by the API route (server) and kept free of browser code.

export type CleanLead = {
  email: string;
  firstName: string | null;
  lifeEvent: string;
  leadMagnet: string | null;
  consentEmail: boolean;
  consentText: string | null;
  utmSource: string;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  gclid: string | null;
  fbclid: string | null;
  referrer: string | null;
  landingPage: string | null;
};

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const clean = (v: unknown, max = 200): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

const lower = (v: unknown, max = 200): string | null => clean(v, max)?.toLowerCase() ?? null;

/**
 * Turns whatever the form sent into a safe database row.
 * - spam: the hidden "company" field was filled in (bots do that, people can't see it)
 * - valid: the email looks real
 */
export function cleanLead(input: unknown): { spam: boolean; valid: boolean; lead: CleanLead } {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;

  const email = lower(b.email, 254) ?? '';
  const referrer = clean(b.referrer, 500);

  // Source: the utm_source tag if there is one, else the site they came from, else "direct".
  let source = lower(b.utm_source, 100);
  if (!source && referrer) {
    try {
      source = new URL(referrer).hostname.replace(/^www\./, '');
    } catch {
      source = 'referral';
    }
  }

  return {
    spam: !!clean(b.company),
    valid: EMAIL_PATTERN.test(email),
    lead: {
      email,
      firstName: clean(b.first_name, 80),
      lifeEvent: lower(b.life_event, 50) ?? 'divorce_separation',
      leadMagnet: lower(b.lead_magnet, 80),
      consentEmail: b.consent_email === true,
      consentText: clean(b.consent_text, 500),
      utmSource: source ?? 'direct',
      utmMedium: lower(b.utm_medium, 100),
      utmCampaign: lower(b.utm_campaign, 150),
      utmContent: clean(b.utm_content, 150),
      utmTerm: clean(b.utm_term, 150),
      gclid: clean(b.gclid, 200),
      fbclid: clean(b.fbclid, 300),
      referrer,
      landingPage: clean(b.landing_page, 500),
    },
  };
}
