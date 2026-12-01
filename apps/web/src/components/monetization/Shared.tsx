"use client";

import { useRef, useState } from "react";
import { AlertTriangle, BadgeCheck, LifeBuoy, X } from "lucide-react";
import { api, DISCLAIMER } from "@/lib/monetization";

export function Disclaimer({ className = "" }: { className?: string }) {
  return (
    <p className={`rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900 ${className}`} role="note">
      {DISCLAIMER}
    </p>
  );
}

export interface PublicCredential {
  level: number;
  levelName: string;
  badges: string[];
}

/** Level + lived-experience badges. Never legal names, credential numbers or documents. */
export function CredentialBadges({ credential }: { credential?: PublicCredential | null }) {
  if (!credential || credential.badges.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {credential.badges.map((b, i) => (
        <span
          key={b}
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
            i === 0 && credential.level >= 1 ? "bg-brand-50 text-brand-700 ring-1 ring-brand-200" : "bg-stone-100 text-stone-700"
          }`}
        >
          {i === 0 && credential.level >= 1 ? <BadgeCheck className="h-3.5 w-3.5" aria-hidden /> : null}
          {b}
        </span>
      ))}
    </div>
  );
}

/**
 * The in-app crisis "Escalate" button. Always shows 988/911 first, then
 * alerts the MyAlongside safety team.
 */
export function EscalateButton({ matchId }: { matchId: string }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [note, setNote] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "notNotified" | "error">("idle");

  // showModal() makes the page behind inert, closes on Escape and returns
  // focus to the Escalate button. Focus starts on the heading so screen
  // readers go straight into the crisis information.
  function openDialog() {
    if (state === "sent") setNote(""); // don't attach an old note to a new emergency
    if (state !== "sending") setState("idle");
    dialogRef.current?.showModal();
    titleRef.current?.focus();
  }

  async function escalate() {
    setState("sending");
    try {
      const res = await api<{ safetyTeamNotified?: boolean }>("/api/credentialing/escalate", { method: "POST", body: { matchId, note } });
      // Recorded is not the same as alerted: only an explicit true counts.
      setState(res.safetyTeamNotified === true ? "sent" : "notNotified");
    } catch {
      setState("error");
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={openDialog}
        aria-haspopup="dialog"
        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
      >
        <LifeBuoy className="h-4 w-4" aria-hidden /> Escalate
      </button>
      {/* No display utility (flex/grid/block) here: it would show the dialog while closed. */}
      <dialog
        ref={dialogRef}
        aria-labelledby="escalate-title"
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl bg-white p-6 text-left shadow-xl backdrop:bg-stone-900/50"
      >
            <div className="flex items-start justify-between">
              <h2 id="escalate-title" ref={titleRef} tabIndex={-1} className="flex items-center gap-2 text-lg font-bold text-stone-900">
                <AlertTriangle className="h-5 w-5 text-rose-600" aria-hidden /> Someone may be in crisis
              </h2>
              <button type="button" onClick={() => dialogRef.current?.close()} aria-label="Close" className="rounded-lg p-1 text-stone-400 hover:bg-stone-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <ul className="mt-4 space-y-2 text-sm text-stone-700">
              <li><strong>Immediate danger?</strong> Call <a className="font-semibold text-rose-700 underline" href="tel:911">911</a> now.</li>
              <li><strong>Thoughts of suicide or emotional crisis?</strong> Call or text <a className="font-semibold text-rose-700 underline" href="tel:988">988</a> (Suicide &amp; Crisis Lifeline), any time.</li>
              <li>Stay with them in the chat and share these numbers.</li>
            </ul>
            {state === "sent" ? (
              <p role="status" className="mt-5 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">We&apos;ve emailed the MyAlongside safety team. They may not see it right away, so don&apos;t wait for a reply: use 911 or 988 above if anyone needs help now.</p>
            ) : (
              <>
                <label className="mt-5 block text-xs font-medium text-stone-600" htmlFor="escalate-note">What&apos;s happening? (optional, goes to the safety team only)</label>
                <textarea id="escalate-note" className="input-field mt-1 h-20" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
                {state === "notNotified" && <p role="alert" className="mt-2 text-sm font-medium text-rose-700">This was recorded, but we couldn&apos;t alert the safety team. Don&apos;t wait for them: use 911 or 988 above now. You can also try again.</p>}
                {state === "error" && <p role="alert" className="mt-2 text-sm font-medium text-rose-700">Couldn&apos;t reach the safety team. Use 911 or 988 above now. You can also try again.</p>}
                <button type="button" onClick={() => void escalate()} disabled={state === "sending"} className="mt-4 w-full rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
                  {state === "sending" ? "Alerting…" : "Alert the safety team"}
                </button>
              </>
            )}
      </dialog>
    </>
  );
}
