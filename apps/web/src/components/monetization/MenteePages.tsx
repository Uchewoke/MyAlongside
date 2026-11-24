"use client";

import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Gift, Star } from "lucide-react";
import { useAuthStore } from "@/store/useAuthStore";
import { api, money, useApiData, type Catalog } from "@/lib/monetization";
import { Disclaimer } from "./Shared";

// ── Gift purchase ─────────────────────────────────────────────────────────────

export function GiftPage() {
  const token = useAuthStore((s) => s.token);
  const params = useSearchParams();
  const catalog = useApiData<Catalog>("/api/billing/catalog");
  const gifts = (catalog.data?.plans.find((p) => p.code === "COMPANION")?.prices ?? []).filter((p) => p.kind === "GIFT");
  const [months, setMonths] = useState<number | null>(null);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function buy() {
    if (!token) {
      window.location.href = `/login?next=${encodeURIComponent("/pricing/gift")}`;
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { url } = await api<{ url: string }>("/api/billing/gift/checkout", { method: "POST", body: { months, recipientEmail: email || undefined } });
      window.location.href = url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start checkout.");
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-xl px-4 py-14">
      <h1 className="flex items-center gap-2 text-3xl font-bold text-stone-900"><Gift className="h-7 w-7 text-brand-600" aria-hidden />Gift a Companion</h1>
      <p className="mt-2 text-stone-600">Give someone a mentor who&apos;s been through it. You&apos;ll get a code to share (and we can email it for you). They stay anonymous: you&apos;ll never see who redeemed it or anything they talk about.</p>
      {params.get("canceled") && <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">Checkout was canceled. You haven&apos;t been charged.</p>}
      <fieldset className="mt-6">
        <legend className="text-sm font-medium text-stone-700">How long?</legend>
        <div className="mt-2 grid grid-cols-3 gap-3">
          {gifts.map((g) => (
            <label key={g.lookupKey} className={`cursor-pointer rounded-xl border p-3 text-center ${months === g.months ? "border-brand-500 bg-brand-50" : "border-stone-200"}`}>
              <input type="radio" name="gift-months" className="sr-only" checked={months === g.months} onChange={() => setMonths(g.months)} />
              <span className="block text-lg font-bold text-stone-900">{g.months} mo</span>
              <span className="text-sm text-stone-600">{money(g.amountCents)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-5 block text-sm font-medium text-stone-700" htmlFor="gift-email">Their email (optional)</label>
      <input id="gift-email" type="email" className="input-field mt-1" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="We'll send the gift link here" />
      {error && <p className="mt-3 text-sm text-rose-700" role="alert">{error}</p>}
      <button type="button" className="btn-primary mt-6" disabled={!months || busy} onClick={() => void buy()}>{busy ? "Redirecting…" : "Continue to payment"}</button>
    </main>
  );
}

export function GiftSuccessPage() {
  const gifts = useApiData<{ gifts: { id: string; months: number; status: string; code: string | null; recipientEmail: string | null }[] }>("/api/billing/gifts");
  const latest = gifts.data?.gifts[0];
  return (
    <main className="mx-auto max-w-xl px-4 py-14 text-center">
      <h1 className="text-3xl font-bold text-stone-900">Thank you for your gift</h1>
      {latest?.code ? (
        <>
          <p className="mt-3 text-stone-600">Here&apos;s the code for {latest.months} month{latest.months > 1 ? "s" : ""} of Companion{latest.recipientEmail ? ` (we emailed it to ${latest.recipientEmail} too)` : ""}:</p>
          <p className="mt-4 rounded-2xl bg-brand-50 px-6 py-4 font-mono text-2xl font-bold tracking-wider text-brand-700">{latest.code}</p>
          <p className="mt-3 text-sm text-stone-500">They can redeem it at myalongside.com/redeem. You can find it again in Billing.</p>
        </>
      ) : (
        <p className="mt-3 text-stone-600">Your payment went through. Your code is on its way by email and will appear in Billing in a moment.</p>
      )}
      <Link href="/dashboard/billing" className="btn-secondary mt-8">Go to Billing</Link>
    </main>
  );
}

// ── Redemption ────────────────────────────────────────────────────────────────

export function RedeemPage() {
  const params = useSearchParams();
  const token = useAuthStore((s) => s.token);
  const [code, setCode] = useState(params.get("code") ?? "");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function redeem() {
    setBusy(true);
    setResult(null);
    try {
      const r = await api<{ plan: string; months: number; endsAt: string }>("/api/billing/redeem", { method: "POST", body: { code } });
      setResult({ ok: true, text: `You're on ${r.plan === "GUIDE" ? "Guide" : "Companion"} for ${r.months} month${r.months > 1 ? "s" : ""}, until ${new Date(r.endsAt).toLocaleDateString()}.` });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : "That code didn't work." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-md px-4 py-14">
      <h1 className="text-3xl font-bold text-stone-900">Redeem a code</h1>
      <p className="mt-2 text-stone-600">Gift codes and codes from sponsors (attorneys, mediators, churches, employers). Whoever paid never sees who you are or what you talk about.</p>
      {!token ? (
        <div className="mt-6 flex gap-3">
          <Link href={`/signup?next=${encodeURIComponent(`/redeem?code=${code}`)}`} className="btn-primary">Create a free account</Link>
          <Link href={`/login?next=${encodeURIComponent(`/redeem?code=${code}`)}`} className="btn-secondary">Sign in</Link>
        </div>
      ) : (
        <>
          <label className="mt-6 block text-sm font-medium text-stone-700" htmlFor="redeem-code">Code</label>
          <input id="redeem-code" className="input-field mt-1 font-mono uppercase" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" />
          <button type="button" className="btn-primary mt-4" disabled={busy || code.trim().length < 4} onClick={() => void redeem()}>{busy ? "Checking…" : "Redeem"}</button>
        </>
      )}
      {result && (
        <p className={`mt-4 rounded-xl px-4 py-3 text-sm ${result.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`} role="status">
          {result.text} {result.ok && <Link href="/find-mentor" className="font-semibold underline">Find your mentor</Link>}
        </p>
      )}
    </main>
  );
}

export function PlanSuccessPage() {
  return (
    <main className="mx-auto max-w-xl px-4 py-14 text-center">
      <h1 className="text-3xl font-bold text-stone-900">You&apos;re all set</h1>
      <p className="mt-3 text-stone-600">Your plan is active (it can take a few seconds to show up). Thank you for being here.</p>
      <div className="mt-8 flex justify-center gap-3">
        <Link href="/find-mentor" className="btn-primary">Find your mentor</Link>
        <Link href="/dashboard/billing" className="btn-secondary">Billing</Link>
      </div>
      <Disclaimer className="mt-10" />
    </main>
  );
}

// ── Sponsor report (counts only) ──────────────────────────────────────────────

export function SponsorReportPage() {
  const params = useSearchParams();
  const token = params.get("token");
  const report = useApiData<{ sponsor: string; codes: { code: string; seatCount: number; seatsRedeemed: number; expiresAt: string; active: boolean }[] }>(
    token ? `/api/billing/sponsor-report?token=${encodeURIComponent(token)}` : null
  );
  return (
    <main className="mx-auto max-w-2xl px-4 py-14">
      <h1 className="text-3xl font-bold text-stone-900">Sponsor report</h1>
      <p className="mt-2 text-sm text-stone-600">Redemption counts only. To protect the people you&apos;re helping, MyAlongside never shares who redeemed a code or anything about their conversations.</p>
      {report.error && <p className="mt-6 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800">{report.error}</p>}
      {report.data && (
        <div className="card mt-6 p-5">
          <h2 className="font-semibold text-stone-900">{report.data.sponsor}</h2>
          <table className="mt-3 w-full text-left text-sm">
            <thead><tr className="text-xs uppercase text-stone-500"><th className="py-2">Code</th><th>Redeemed</th><th>Expires</th></tr></thead>
            <tbody>
              {report.data.codes.map((c) => (
                <tr key={c.code} className="border-t border-stone-100">
                  <td className="py-2 font-mono">{c.code}</td>
                  <td>{c.seatsRedeemed} of {c.seatCount}</td>
                  <td>{new Date(c.expiresAt).toLocaleDateString()}{c.active ? "" : " (inactive)"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}

// ── Mentee billing & journey ──────────────────────────────────────────────────

export function BillingPage() {
  const me = useApiData<any>("/api/billing/me");
  const gifts = useApiData<{ gifts: any[] }>("/api/billing/gifts");
  const ratings = useApiData<{ due: { matchId: string; mentorName: string; week: number }[] }>("/api/credentialing/ratings/due");
  const [cancelStep, setCancelStep] = useState<"none" | "offer" | "confirm">("none");
  const [msg, setMsg] = useState<string | null>(null);
  const [graduated, setGraduated] = useState(false);

  if (me.status === 404) {
    return <div className="mx-auto max-w-xl px-4 py-14"><p className="text-stone-600">Billing is managed on the <Link className="underline" href="/dashboard/paywall">upgrade page</Link>.</p></div>;
  }
  const ent = me.data?.entitlements;
  const live = (me.data?.subscriptions ?? []).find((s: any) => ["ACTIVE", "TRIALING", "PAST_DUE", "PAUSED"].includes(s.status));
  const act = async (fn: () => Promise<unknown>, text: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg(text);
      await me.reload();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Something went wrong.");
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <h1 className="text-2xl font-bold text-stone-900">Billing</h1>
      {msg && <p className="rounded-xl bg-stone-100 px-4 py-3 text-sm text-stone-800" role="status">{msg}</p>}

      <section className="card p-5">
        <h2 className="font-semibold text-stone-900">Your plan</h2>
        {me.loading ? <p className="mt-2 text-sm text-stone-400">Loading…</p> : (
          <>
            <p className="mt-2 text-stone-700">
              {ent?.plan === "FIRST_STEPS" && `Free trial — ends ${new Date(ent.trialEndsAt).toLocaleDateString()}.`}
              {ent?.plan === "NONE" && "Your free trial has ended."}
              {live && `${live.planName}${live.price ? ` · ${live.price.label}` : ""} · ${live.status === "PAUSED" ? `paused until ${new Date(live.pausedUntil).toLocaleDateString()}` : live.cancelAtPeriodEnd ? `ends ${new Date(live.currentPeriodEnd).toLocaleDateString()}` : `renews ${new Date(live.currentPeriodEnd).toLocaleDateString()}`}`}
            </p>
            {ent?.entitlements?.canBookLive && <p className="mt-1 text-sm text-stone-600">Live sessions left this period: {ent.liveSessionsRemaining}</p>}
            <div className="mt-4 flex flex-wrap gap-2">
              {(!live || ent?.plan === "FIRST_STEPS") && <Link href="/pricing" className="btn-primary px-4 py-2">Choose a plan</Link>}
              {live?.source === "STRIPE" && live.status === "PAUSED" && <button type="button" className="btn-secondary px-4 py-2" onClick={() => void act(() => api("/api/billing/resume", { method: "POST" }), "Welcome back — your plan has resumed.")}>Resume now</button>}
              {live?.source === "STRIPE" && !live.cancelAtPeriodEnd && live.status !== "PAUSED" && cancelStep === "none" && (
                <button type="button" className="btn-ghost" onClick={() => setCancelStep("offer")}>Cancel plan</button>
              )}
            </div>
            {cancelStep === "offer" && (
              <div className="mt-4 rounded-xl border border-brand-200 bg-brand-50 p-4">
                <p className="font-medium text-stone-900">Need a break instead?</p>
                <p className="mt-1 text-sm text-stone-600">Pause for a month or two. You won&apos;t be charged, and your mentor and history will be here when you&apos;re back.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {[1, 2].map((m) => (
                    <button key={m} type="button" className="btn-primary px-4 py-2" onClick={() => void act(() => api("/api/billing/pause", { method: "POST", body: { months: m } }), `Paused for ${m} month${m > 1 ? "s" : ""}.`).then(() => setCancelStep("none"))}>
                      Pause {m} month{m > 1 ? "s" : ""}
                    </button>
                  ))}
                  <button type="button" className="btn-ghost" onClick={() => setCancelStep("confirm")}>No thanks, cancel</button>
                </div>
              </div>
            )}
            {cancelStep === "confirm" && (
              <div className="mt-4 rounded-xl border border-stone-200 p-4">
                <p className="text-sm text-stone-700">Your plan will stay active until the end of this billing period, then stop.</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" className="btn-secondary px-4 py-2" onClick={() => void act(() => api("/api/billing/cancel", { method: "POST" }), "Canceled. You keep access until the period ends.").then(() => setCancelStep("none"))}>Confirm cancel</button>
                  <button type="button" className="btn-ghost" onClick={() => setCancelStep("none")}>Keep my plan</button>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {(ratings.data?.due ?? []).length > 0 && (
        <section className="card p-5">
          <h2 className="font-semibold text-stone-900">How is it going?</h2>
          <p className="mt-1 text-sm text-stone-600">A quick check-in helps us keep mentoring quality high. Your mentor only ever sees averages, never your rating or comment.</p>
          {ratings.data!.due.map((r) => <RatingPrompt key={`${r.matchId}-${r.week}`} {...r} onDone={() => void ratings.reload()} />)}
        </section>
      )}

      <section className="card p-5">
        <h2 className="font-semibold text-stone-900">Feeling steadier?</h2>
        <p className="mt-1 text-sm text-stone-600">When your journey feels complete, mark it here. If you later become a Certified mentor, we&apos;ll credit your last paid month back to you.</p>
        {graduated ? (
          <p className="mt-3 text-sm text-stone-700">Congratulations on how far you&apos;ve come. <Link className="font-semibold text-brand-700 underline" href="/mentors/earn">Become a mentor</Link> and walk alongside someone else.</p>
        ) : (
          <button type="button" className="btn-secondary mt-3 px-4 py-2" onClick={() => void act(() => api("/api/billing/journey/complete", { method: "POST" }), "Journey marked complete.").then(() => setGraduated(true))}>Mark my journey complete</button>
        )}
      </section>

      {(gifts.data?.gifts ?? []).length > 0 && (
        <section className="card p-5">
          <h2 className="font-semibold text-stone-900">Gifts you&apos;ve given</h2>
          <ul className="mt-2 space-y-2 text-sm">
            {gifts.data!.gifts.map((g) => (
              <li key={g.id} className="flex flex-wrap justify-between gap-2 border-t border-stone-100 pt-2">
                <span>{g.months} month{g.months > 1 ? "s" : ""} · {g.redeemed ? "redeemed" : g.status.toLowerCase().replace("_", " ")}</span>
                {g.code && <span className="font-mono">{g.code}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {(me.data?.credits ?? []).length > 0 && (
        <section className="card p-5">
          <h2 className="font-semibold text-stone-900">Account credit</h2>
          {me.data.credits.map((c: any, i: number) => <p key={i} className="mt-1 text-sm text-stone-700">{money(c.amountCents)} · {c.reason}</p>)}
        </section>
      )}
      <Disclaimer />
    </div>
  );
}

function RatingPrompt({ matchId, mentorName, week, onDone }: { matchId: string; mentorName: string; week: number; onDone: () => void }) {
  const [score, setScore] = useState(0);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="mt-4 border-t border-stone-100 pt-4">
      <p className="text-sm font-medium text-stone-800">Week {week} with {mentorName}</p>
      <div className="mt-2 flex gap-1" role="radiogroup" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={score === n} aria-label={`${n} star${n > 1 ? "s" : ""}`} onClick={() => setScore(n)}>
            <Star className={`h-6 w-6 ${n <= score ? "fill-amber-400 text-amber-400" : "text-stone-300"}`} />
          </button>
        ))}
      </div>
      <textarea className="input-field mt-2 h-16" placeholder="Anything to add? (optional, private)" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} />
      {error && <p className="mt-1 text-xs text-rose-700">{error}</p>}
      <button
        type="button"
        className="btn-secondary mt-2 px-4 py-2"
        disabled={!score}
        onClick={() => void api("/api/credentialing/ratings", { method: "POST", body: { matchId, week, score, comment: comment || undefined } }).then(onDone).catch((e) => setError(e.message))}
      >
        Send
      </button>
    </div>
  );
}
