"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { POLICY_UPDATE, formatPolicyDate } from "@/lib/policy-update";

const DAY = 24 * 60 * 60 * 1000;

/**
 * In-app notice of the upcoming Privacy Policy change. Shows site-wide until
 * `showDaysAfter` days past the effective date; a dismissal is remembered per
 * browser. Renders nothing on the server, so the page never flashes it.
 */
export default function PolicyUpdateBanner() {
  const [visible, setVisible] = useState(false);
  const storageKey = `policy-banner-dismissed:${POLICY_UPDATE.id}`;
  const effective = new Date(`${POLICY_UPDATE.effectiveDate}T00:00:00Z`).getTime();

  useEffect(() => {
    if (Date.now() > effective + POLICY_UPDATE.showDaysAfter * DAY) return;
    let dismissed = false;
    try {
      dismissed = window.localStorage.getItem(storageKey) === "1";
    } catch {
      // Storage blocked (private mode etc.): just show the banner.
    }
    if (!dismissed) setVisible(true);
  }, [effective, storageKey]);

  if (!visible) return null;

  const date = formatPolicyDate(POLICY_UPDATE.effectiveDate);
  const upcoming = Date.now() < effective;

  function dismiss() {
    setVisible(false);
    try {
      window.localStorage.setItem(storageKey, "1");
    } catch {
      // Ignore: it will simply show again next visit.
    }
  }

  return (
    <div
      role="region"
      aria-label="Privacy Policy update"
      className="fixed inset-x-4 bottom-4 z-[60] mx-auto max-w-2xl rounded-2xl border border-stone-200 bg-white p-4 pr-12 text-sm text-stone-700 shadow-xl sm:p-5 sm:pr-14"
    >
      <p>
        <strong className="text-stone-900">
          {upcoming ? `We're updating our Privacy Policy on ${date}.` : `We updated our Privacy Policy on ${date}.`}
        </strong>{" "}
        <span className="hidden sm:inline">
          Video and voice calls {upcoming ? "will run" : "now run"} through Jitsi Meet hosted by 8x8. Calls are still
          never recorded.{" "}
        </span>
        <span className="sm:hidden">Calls move to 8x8&apos;s Jitsi, never recorded. </span>
        <Link href={POLICY_UPDATE.href} onClick={dismiss} className="font-semibold text-brand-600 hover:text-brand-700">
          Read what&apos;s changing →
        </Link>
      </p>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss privacy policy notice"
        className="absolute right-3 top-3 rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700 sm:right-4 sm:top-4"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
