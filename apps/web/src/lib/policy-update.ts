/**
 * The pending Privacy Policy change (section 10 promises email + in-app banner
 * at least 14 days ahead). Change EFFECTIVE_DATE here only; the banner and the
 * privacy page both read it.
 */
export const POLICY_UPDATE = {
  /** Day the updated policy takes effect (UTC). */
  effectiveDate: "2026-12-17",
  /** How long the banner stays up after the effective date. */
  showDaysAfter: 7,
  href: "/legal/privacy#upcoming-changes",
  /** Bump if a later change needs the banner shown again to people who dismissed this one. */
  id: "privacy-2026-12-video",
};

export function formatPolicyDate(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
