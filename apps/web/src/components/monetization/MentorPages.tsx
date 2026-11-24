"use client";

import Link from "next/link";
import { useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { CheckCircle2, Circle, Clock, XCircle } from "lucide-react";
import { API_BASE } from "@/lib/constants";
import { useAuthStore } from "@/store/useAuthStore";
import { api, money, useApiData } from "@/lib/monetization";
import { Disclaimer } from "./Shared";

const STATUS_ICON: Record<string, React.ReactNode> = {
  PASSED: <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-label="Done" />,
  PENDING: <Clock className="h-5 w-5 text-amber-500" aria-label="In progress" />,
  FAILED: <XCircle className="h-5 w-5 text-rose-600" aria-label="Not passed" />,
  EXPIRED: <XCircle className="h-5 w-5 text-rose-600" aria-label="Expired" />,
  NOT_STARTED: <Circle className="h-5 w-5 text-stone-300" aria-label="Not started" />,
};

function useAct(reload: () => Promise<void>) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const act = async (fn: () => Promise<unknown>, text: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text });
      await reload();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Something went wrong." });
    }
  };
  return { msg, act };
}

// ── Ladder ────────────────────────────────────────────────────────────────────

export function LadderPage() {
  const params = useSearchParams();
  const ladder = useApiData<any>("/api/credentialing/ladder");
  const training = useApiData<{ modules: any[] }>("/api/credentialing/training");
  const { msg, act } = useAct(async () => {
    await Promise.all([ladder.reload(), training.reload()]);
  });
  const [statement, setStatement] = useState("");
  const [times, setTimes] = useState("");
  const mockIdentity = params.get("mockIdentity");

  if (ladder.status === 404) return <div className="p-8 text-stone-600">The mentor ladder isn&apos;t open yet.</div>;
  if (ladder.loading || !ladder.data) return <div className="p-8 text-stone-400">{ladder.error ?? "Loading…"}</div>;
  const L = ladder.data;
  const step = (key: string) => L.steps.find((s: any) => s.key === key);
  const levels = [1, 2, 3];

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <header>
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-brand-600">Alongside Mentor Ladder</p>
        <h1 className="mt-1 text-2xl font-bold text-stone-900">You&apos;re a {L.levelName}</h1>
        {L.nextLevel && <p className="mt-1 text-stone-600">{L.missingForNext.length === 0 ? "Everything's done for the next level — our team will review and grant it shortly." : `${L.missingForNext.length} thing${L.missingForNext.length > 1 ? "s" : ""} left for the next level.`}</p>}
        {L.matchingPaused && <p className="mt-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">New matches are paused on your profile right now (a review or recertification is in progress). We&apos;ll be in touch.</p>}
      </header>
      {msg && <p className={`rounded-xl px-4 py-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`} role="status">{msg.text}</p>}

      {mockIdentity && step("id_verification")?.status !== "PASSED" && (
        <div className="rounded-xl border border-dashed border-stone-300 p-4 text-sm">
          <p className="font-medium">Dev identity check (mock provider)</p>
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn-primary px-3 py-1.5" onClick={() => void act(() => api("/api/credentialing/identity/mock-complete", { method: "POST", body: { sessionId: mockIdentity, passed: true } }), "Identity verified (mock).")}>Pass</button>
            <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => void act(() => api("/api/credentialing/identity/mock-complete", { method: "POST", body: { sessionId: mockIdentity, passed: false } }), "Identity failed (mock).")}>Fail</button>
          </div>
        </div>
      )}

      {levels.map((lvl) => (
        <section key={lvl} className={`card p-5 ${L.level >= lvl ? "opacity-80" : ""}`}>
          <h2 className="font-semibold text-stone-900">Level {lvl}: {["", "Verified Peer", "Certified Alongside Mentor", "Credentialed Guide"][lvl]} {L.level >= lvl && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">earned</span>}</h2>
          <ul className="mt-3 space-y-3">
            {L.steps.filter((s: any) => s.level === lvl).map((s: any) => (
              <li key={s.key} className="flex items-start gap-3">
                {STATUS_ICON[s.status]}
                <div className="flex-1">
                  <p className="text-sm font-medium text-stone-800">{s.label}</p>
                  {s.detail && <p className="text-xs text-stone-500">{s.detail}</p>}
                  {s.key === "application" && s.status !== "PASSED" && (
                    <div className="mt-2">
                      <textarea className="input-field h-28" value={statement} onChange={(e) => setStatement(e.target.value)} placeholder="Your lived experience: what you went through, what helped, and why you want to walk alongside others." maxLength={5000} />
                      <button type="button" className="btn-primary mt-2 px-4 py-2" disabled={statement.trim().length < 100} onClick={() => void act(() => api("/api/credentialing/apply", { method: "POST", body: { statement } }), "Application submitted.")}>Submit application</button>
                    </div>
                  )}
                  {s.key === "id_verification" && ["NOT_STARTED", "FAILED"].includes(s.status) && (
                    <button type="button" className="btn-secondary mt-2 px-3 py-1.5" onClick={() => void act(async () => { const r = await api<{ url: string }>("/api/credentialing/identity/start", { method: "POST" }); window.location.href = r.url; }, "Redirecting…")}>Verify my ID</button>
                  )}
                  {s.key === "background_check" && s.status === "NOT_STARTED" && <BackgroundConsent onDone={() => void ladder.reload()} />}
                  {s.key === "video_interview" && s.status === "NOT_STARTED" && (
                    <div className="mt-2 flex gap-2">
                      <input className="input-field" value={times} onChange={(e) => setTimes(e.target.value)} placeholder="Times that work for you (with time zone)" />
                      <button type="button" className="btn-secondary px-3 py-1.5" disabled={times.length < 3} onClick={() => void act(() => api("/api/credentialing/interview", { method: "POST", body: { preferredTimes: times } }), "Interview requested — we'll email you a link.")}>Request</button>
                    </div>
                  )}
                  {(s.key === "mentor_agreement" || s.key === "code_of_conduct") && s.status !== "PASSED" && <AgreementSigner agreementKey={s.key} onDone={() => void ladder.reload()} />}
                  {s.key === "external_credential" && s.status !== "PASSED" && <CredentialUpload onDone={() => void ladder.reload()} />}
                </div>
              </li>
            ))}
          </ul>
          {training.data && (
            <div className="mt-4 border-t border-stone-100 pt-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">Training for this level</p>
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {training.data.modules.filter((m) => m.tier === ({ 1: "CORE", 2: "ADVANCED", 3: "LIVE" } as Record<number, string>)[lvl]).map((m) => (
                  <li key={m.key}>
                    <Link href={`/mentor/training/${m.key}`} className="flex items-center gap-2 rounded-xl border border-stone-200 px-3 py-2 text-sm hover:border-brand-300">
                      {STATUS_ICON[m.status === "OUTDATED" ? "EXPIRED" : m.status]}
                      <span className="flex-1">{m.title}</span>
                      {m.bestScore !== null && <span className="text-xs text-stone-500">{m.bestScore}%</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ))}
      <Disclaimer />
    </div>
  );
}

function BackgroundConsent({ onDone }: { onDone: () => void }) {
  const disclosure = useApiData<any>("/api/credentialing/agreements/fcra_disclosure");
  const authorization = useApiData<any>("/api/credentialing/agreements/fcra_authorization");
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (step === 0) return <button type="button" className="btn-secondary mt-2 px-3 py-1.5" onClick={() => setStep(1)}>Start background check</button>;
  const doc = step === 1 ? disclosure.data : authorization.data;
  return (
    <div className="mt-2 rounded-xl border border-stone-200 p-3">
      <p className="text-sm font-semibold">{doc?.title}</p>
      <pre className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap font-sans text-xs text-stone-700">{doc?.body}</pre>
      {step === 1 ? (
        <button type="button" className="btn-secondary mt-2 px-3 py-1.5" onClick={() => setStep(2)}>I&apos;ve read the disclosure</button>
      ) : (
        <>
          <input className="input-field mt-2" placeholder="Type your full legal name to authorize" value={name} onChange={(e) => setName(e.target.value)} />
          {error && <p className="mt-1 text-xs text-rose-700">{error}</p>}
          <button
            type="button"
            className="btn-primary mt-2 px-3 py-1.5"
            disabled={name.trim().length < 2}
            onClick={() =>
              void api<{ invitationUrl: string | null }>("/api/credentialing/background-check/consent", { method: "POST", body: { signedName: name, disclosureVersion: disclosure.data.version, disclosureAccepted: true, authorizationAccepted: true } })
                .then((r) => (r.invitationUrl ? (window.location.href = r.invitationUrl) : onDone()))
                .catch((e) => setError(e.message))
            }
          >
            Authorize and continue
          </button>
        </>
      )}
    </div>
  );
}

function AgreementSigner({ agreementKey, onDone }: { agreementKey: string; onDone: () => void }) {
  const doc = useApiData<any>(`/api/credentialing/agreements/${agreementKey}`);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (!open) return <button type="button" className="btn-secondary mt-2 px-3 py-1.5" onClick={() => setOpen(true)}>Review and sign</button>;
  return (
    <div className="mt-2 rounded-xl border border-stone-200 p-3">
      <p className="text-sm font-semibold">{doc.data?.title} <span className="text-xs font-normal text-stone-500">v{doc.data?.version}</span></p>
      <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap font-sans text-xs text-stone-700">{doc.data?.body}</pre>
      <input className="input-field mt-2" placeholder="Type your full name to sign" value={name} onChange={(e) => setName(e.target.value)} />
      {error && <p className="mt-1 text-xs text-rose-700">{error}</p>}
      <button type="button" className="btn-primary mt-2 px-3 py-1.5" disabled={name.trim().length < 2} onClick={() => void api(`/api/credentialing/agreements/${agreementKey}/sign`, { method: "POST", body: { signedName: name, version: doc.data.version } }).then(onDone).catch((e) => setError(e.message))}>
        Sign
      </button>
    </div>
  );
}

function CredentialUpload({ onDone }: { onDone: () => void }) {
  const token = useAuthStore((s) => s.token);
  const [form, setForm] = useState({ credentialType: "STATE_CERTIFIED_PEER_SPECIALIST", issuingBody: "", credentialNumber: "", state: "", expiresAt: "" });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const { id } = await api<{ id: string }>("/api/credentialing/credentials", {
        method: "POST",
        body: { ...form, state: form.state || undefined, expiresAt: new Date(`${form.expiresAt}T00:00:00Z`).toISOString() },
      });
      if (file) {
        const res = await fetch(`${API_BASE}/api/credentialing/credentials/${id}/document`, {
          method: "PUT",
          headers: { "Content-Type": file.type, Authorization: `Bearer ${token}` },
          body: file,
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error ?? "Upload failed.");
      }
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2 grid gap-2 rounded-xl border border-stone-200 p-3 sm:grid-cols-2">
      <select className="input-field" value={form.credentialType} onChange={(e) => setForm({ ...form, credentialType: e.target.value })}>
        {["STATE_CERTIFIED_PEER_SPECIALIST", "CERTIFIED_PEER_RECOVERY_SPECIALIST", "NATIONAL_PEER_SUPPORT_CERTIFICATION", "LCSW", "LPC", "LMFT", "OTHER_LICENSE"].map((t) => <option key={t} value={t}>{t.replace(/_/g, " ").toLowerCase()}</option>)}
      </select>
      <input className="input-field" placeholder="Issuing body" value={form.issuingBody} onChange={(e) => setForm({ ...form, issuingBody: e.target.value })} />
      <input className="input-field" placeholder="Credential number" value={form.credentialNumber} onChange={(e) => setForm({ ...form, credentialNumber: e.target.value })} autoComplete="off" />
      <input className="input-field" placeholder="State (e.g. TX)" maxLength={2} value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })} />
      <label className="text-xs text-stone-600">Expires<input type="date" className="input-field mt-1" value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} /></label>
      <label className="text-xs text-stone-600">Document (PDF or image, under 10 MB)<input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" className="mt-1 block text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <p className="text-xs text-stone-500 sm:col-span-2">Only our credentialing team can see your number and document. Mentees never see them.</p>
      {error && <p className="text-xs text-rose-700 sm:col-span-2">{error}</p>}
      <button type="button" className="btn-primary px-3 py-1.5 sm:col-span-2" disabled={busy || !form.issuingBody || !form.credentialNumber || !form.expiresAt} onClick={() => void submit()}>{busy ? "Uploading…" : "Submit credential"}</button>
    </div>
  );
}

// ── Training module ───────────────────────────────────────────────────────────

export function TrainingModulePage() {
  const { key } = useParams<{ key: string }>();
  const mod = useApiData<any>(`/api/credentialing/training/${key}`);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  if (!mod.data) return <div className="p-8 text-stone-400">{mod.error ?? "Loading…"}</div>;
  const m = mod.data;
  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-8">
      <Link href="/mentor/ladder" className="text-sm text-brand-700">← Back to the ladder</Link>
      <h1 className="text-2xl font-bold text-stone-900">{m.title}</h1>
      {m.lessons.map((l: any) => (
        <section key={l.title} className="card p-5">
          <h2 className="font-semibold text-stone-900">{l.title}</h2>
          <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-stone-700">{l.body}</p>
        </section>
      ))}
      <section className="card p-5">
        <h2 className="font-semibold text-stone-900">Quiz <span className="text-sm font-normal text-stone-500">(pass mark {m.passPercent}%)</span></h2>
        {m.quiz.map((q: any, i: number) => (
          <fieldset key={q.id} className="mt-4">
            <legend className="text-sm font-medium text-stone-800">{i + 1}. {q.prompt}</legend>
            {q.options.map((o: string, j: number) => (
              <label key={j} className="mt-1 flex items-start gap-2 text-sm text-stone-700">
                <input type="radio" name={q.id} checked={answers[q.id] === j} onChange={() => setAnswers({ ...answers, [q.id]: j })} className="mt-1" />
                {o}
              </label>
            ))}
          </fieldset>
        ))}
        {error && <p className="mt-3 text-sm text-rose-700">{error}</p>}
        {result && (
          <p className={`mt-4 rounded-xl px-4 py-3 text-sm ${result.passed ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900"}`} role="status">
            {result.passed ? `Passed with ${result.scorePercent}%.` : `${result.scorePercent}% — you need ${result.passPercent}%. Review the lessons and try again.`}
          </p>
        )}
        <button type="button" className="btn-primary mt-4" disabled={Object.keys(answers).length < m.quiz.length} onClick={() => void api(`/api/credentialing/training/${key}/submit`, { method: "POST", body: { answers } }).then(setResult).catch((e) => setError(e.message))}>
          Submit answers
        </button>
      </section>
    </div>
  );
}

// ── Earnings ──────────────────────────────────────────────────────────────────

export function EarningsPage() {
  const me = useApiData<any>("/api/payouts/me");
  const { msg, act } = useAct(me.reload);
  const [pct, setPct] = useState<number | null>(null);
  if (me.status === 404) return <div className="p-8 text-stone-600">Mentor pay isn&apos;t open yet.</div>;
  if (!me.data) return <div className="p-8 text-stone-400">{me.error ?? "Loading…"}</div>;
  const d = me.data;
  const stat = (label: string, value: string, hint?: string) => (
    <div className="card p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-stone-500">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-stone-900">{value}</p>
      {hint && <p className="mt-1 text-xs text-stone-500">{hint}</p>}
    </div>
  );

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8">
      <h1 className="text-2xl font-bold text-stone-900">{d.isVolunteer ? "Your impact" : "Earnings"}</h1>
      {msg && <p className={`rounded-xl px-4 py-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`} role="status">{msg.text}</p>}
      {d.payoutsPaused && <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900">Payouts are on hold while a review is open. Earnings keep accruing and will be paid if it&apos;s resolved in your favor.</p>}

      {d.isVolunteer ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {stat("Mentees supported this month", String(d.impact.menteesSupported))}
          {stat("Weeks you showed up this month", String(d.impact.activeWeeksThisMonth))}
          <p className="text-sm text-stone-600 sm:col-span-2">Volunteering as a Verified Peer is unpaid. Reach Certified Alongside Mentor to start earning. <Link className="font-semibold text-brand-700 underline" href="/mentor/ladder">See what&apos;s left</Link>.</p>
        </div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            {stat("This month (projected)", money(d.currentMonth.projectedCents), "Final after month end")}
            {stat("Pending", money(d.pendingCents), "30-day hold for refunds/disputes")}
            {stat("Available", money(d.availableCents), `Paid on the ${d.payoutDay}th if ≥ ${money(d.minPayoutCents)}`)}
            {stat("Paid to date", money(d.paidCents))}
          </div>

          <section className="card p-5">
            <h2 className="font-semibold text-stone-900">Payout account</h2>
            {!d.account ? (
              <button type="button" className="btn-primary mt-3 px-4 py-2" onClick={() => void act(async () => { const r = await api<{ url: string }>("/api/payouts/onboarding", { method: "POST" }); window.location.href = r.url; }, "Redirecting to Stripe…")}>Set up payouts with Stripe</button>
            ) : (
              <div className="mt-2 space-y-2 text-sm text-stone-700">
                <p>{d.account.payoutEligible ? "Ready to receive payouts." : "Stripe still needs a few details (including tax info) before we can pay you."}</p>
                <div className="flex flex-wrap gap-2">
                  {!d.account.payoutEligible && <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => void act(async () => { const r = await api<{ url: string }>("/api/payouts/onboarding", { method: "POST" }); window.location.href = r.url; }, "Redirecting…")}>Finish setup</button>}
                  <button type="button" className="btn-ghost" onClick={() => void act(() => api("/api/payouts/refresh", { method: "POST" }), "Status refreshed.")}>Refresh status</button>
                  <button type="button" className="btn-ghost" onClick={() => void act(async () => { const r = await api<{ url: string }>("/api/payouts/dashboard-link", { method: "POST" }); window.open(r.url, "_blank", "noopener"); }, "Opened Stripe.")}>Open Stripe dashboard</button>
                </div>
                <div className="mt-3 rounded-xl bg-brand-50 p-3">
                  <label className="flex items-center gap-2 font-medium text-stone-800">
                    <input type="checkbox" checked={d.account.donateToPool} onChange={(e) => void act(() => api("/api/payouts/donation", { method: "PUT", body: { donateToPool: e.target.checked, donatePercent: pct ?? d.account.donatePercent } }), e.target.checked ? "Thank you — your payouts will fund free months." : "Donations turned off.")} />
                    Donate my earnings to the Pay It Forward pool
                  </label>
                  {d.account.donateToPool && (
                    <label className="mt-2 flex items-center gap-2 text-xs text-stone-600">
                      Share donated
                      <input type="number" min={1} max={100} className="input-field w-20 py-1" value={pct ?? d.account.donatePercent} onChange={(e) => setPct(Number(e.target.value))} />%
                      <button type="button" className="btn-ghost px-2 py-1" onClick={() => void act(() => api("/api/payouts/donation", { method: "PUT", body: { donateToPool: true, donatePercent: pct ?? d.account.donatePercent } }), "Saved.")}>Save</button>
                    </label>
                  )}
                </div>
              </div>
            )}
          </section>

          <section className="card p-5">
            <h2 className="font-semibold text-stone-900">This month, mentee by mentee</h2>
            <p className="mt-1 text-xs text-stone-500">A mentee is active when you replied and they wrote in enough different weeks (shown below). You&apos;re paid for showing up, never per message.</p>
            <table className="mt-3 w-full text-left text-sm">
              <thead><tr className="text-xs uppercase text-stone-500"><th className="py-2">Mentee</th><th>Active weeks</th><th>Projected</th></tr></thead>
              <tbody>
                {d.currentMonth.breakdown.map((b: any) => (
                  <tr key={b.menteeAlias} className="border-t border-stone-100">
                    <td className="py-2">{b.menteeAlias}</td>
                    <td>{b.qualifyingWeeks} / {b.requiredWeeks}</td>
                    <td>{money(b.projectedCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card p-5">
            <h2 className="font-semibold text-stone-900">Bonus progress</h2>
            <p className="mt-2 text-sm text-stone-700">
              Quality bonus (+{d.bonusProgress.quality.bonusPercent}%): rating {d.bonusProgress.quality.rating ? d.bonusProgress.quality.rating.toFixed(2) : "—"} from {d.bonusProgress.quality.ratings} ratings (need {d.bonusProgress.quality.needRating}+ from {d.bonusProgress.quality.needRatings}+ and no substantiated incidents).
            </p>
            <p className="mt-1 text-sm text-stone-700">Retention bonus: paid once when a mentee stays active with you for {d.bonusProgress.retentionMonthsNeeded} months in a row.</p>
          </section>

          <section className="card p-5">
            <h2 className="font-semibold text-stone-900">History</h2>
            <table className="mt-3 w-full text-left text-sm">
              <thead><tr className="text-xs uppercase text-stone-500"><th className="py-2">Month</th><th>Type</th><th>Mentee</th><th>Amount</th><th>Status</th></tr></thead>
              <tbody>
                {d.events.map((e: any) => (
                  <tr key={e.id} className="border-t border-stone-100">
                    <td className="py-2">{e.periodMonth}</td>
                    <td>{e.type.replace(/_/g, " ").toLowerCase()}</td>
                    <td>{e.menteeAlias ?? ""}</td>
                    <td className={e.amountCents < 0 ? "text-rose-700" : ""}>{money(e.amountCents)}</td>
                    <td>{e.status.toLowerCase()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3 className="mt-5 text-sm font-semibold text-stone-800">Payouts</h3>
            <ul className="mt-2 space-y-1 text-sm text-stone-700">
              {d.payouts.map((p: any) => <li key={p.id}>{new Date(p.createdAt).toLocaleDateString()} · {money(p.amountCents)}{p.donatedCents ? ` (+${money(p.donatedCents)} donated)` : ""} · {p.status.toLowerCase()}</li>)}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}

// ── /mentors/earn landing ─────────────────────────────────────────────────────

export function EarnPage() {
  const terms = useApiData<any>("/api/billing/mentor-terms");
  const t = terms.data;
  return (
    <main className="mx-auto max-w-4xl px-4 py-14">
      <p className="text-sm font-semibold uppercase tracking-[0.2em] text-brand-600">Become a mentor</p>
      <h1 className="mt-2 text-4xl font-bold text-stone-900">Earn for showing up, not for message volume</h1>
      <p className="mt-4 max-w-2xl text-lg text-stone-600">You lived through it. Now you can walk alongside someone who&apos;s in it right now. Start as a volunteer, grow through the Alongside Mentor Ladder, and get paid as you go.</p>

      {!t ? <p className="mt-10 text-stone-400">Loading…</p> : (
        <>
          <section className="mt-12">
            <h2 className="text-2xl font-bold text-stone-900">The Alongside Mentor Ladder</h2>
            <div className="mt-5 grid gap-4 md:grid-cols-3">
              <div className="card p-5">
                <h3 className="font-semibold text-stone-900">1 · {t.levels[1]}</h3>
                <p className="mt-2 text-sm text-stone-600">ID check, background check, your lived-experience story and a short video interview, core training (≥{t.credentialing.quizPassPercent}% on each quiz), and our Code of Conduct. You volunteer with people on their free trial and see your impact.</p>
              </div>
              <div className="card p-5">
                <h3 className="font-semibold text-stone-900">2 · {t.levels[2]}</h3>
                <p className="mt-2 text-sm text-stone-600">After a {t.credentialing.probationDays}-day probation, {t.credentialing.level2MinMentoringHours}+ hours of mentoring, a {t.credentialing.level2MinRating}+ rating from {t.credentialing.level2MinRatings}+ mentees, advanced training and {t.credentialing.supervisorReviewsRequired} supervisor reviews. Paid Companion mentoring.</p>
              </div>
              <div className="card p-5">
                <h3 className="font-semibold text-stone-900">3 · {t.levels[3]}</h3>
                <p className="mt-2 text-sm text-stone-600">Add a verified external credential (such as a state Certified Peer Specialist certification or a relevant license used in a peer role), live-session training and an observed session. Host live Guide sessions.</p>
              </div>
            </div>
          </section>

          <section className="mt-12">
            <h2 className="text-2xl font-bold text-stone-900">How pay works</h2>
            <ul className="mt-5 space-y-3 text-stone-700">
              <li><strong>{money(t.payouts.companionActiveMenteeCents)} per active Companion mentee per month.</strong> Active means you replied and they wrote in at least {t.payouts.activeMinWeeks} different weeks. We never pay per message.</li>
              <li><strong>{money(t.payouts.guideSessionCents, { whole: true })} per completed live Guide session</strong> ({t.payouts.guideSessionMinMinutes}+ minutes, confirmed by both of you) plus {money(t.payouts.guideActiveMenteeCents, { whole: true })} a month per active Guide mentee.</li>
              <li><strong>{money(t.payouts.retentionBonusCents, { whole: true })} retention bonus</strong> when a mentee stays active with you {t.payouts.retentionConsecutiveMonths} months in a row.</li>
              <li><strong>+{t.payouts.qualityBonusPercent}% quality bonus</strong> on a month&apos;s earnings with a {t.payouts.qualityMinRating}+ rating from {t.payouts.qualityMinRatings}+ ratings and no substantiated safety incidents.</li>
              <li>To protect your energy and your mentees, you can hold up to {t.payouts.caps.companionMentees} Companion and {t.payouts.caps.guideMentees} Guide mentees.</li>
              <li>Earnings are held {t.payouts.pendingDays} days (in case of refunds), then paid by Stripe on the {t.payouts.payoutDayOfMonth}th of the month once you have {money(t.payouts.minPayoutCents, { whole: true })} or more. Smaller balances roll over.</li>
              <li>You&apos;re an independent contractor. Stripe collects your tax details and sends 1099s. You can donate any of your earnings to fund free months for people who can&apos;t pay.</li>
            </ul>
          </section>

          <div className="mt-12 flex flex-wrap gap-3">
            <Link href="/become-mentor" className="btn-primary">Apply to mentor</Link>
            <Link href="/mentor/ladder" className="btn-secondary">Already a mentor? See your ladder</Link>
          </div>
          <Disclaimer className="mt-12" />
        </>
      )}
    </main>
  );
}
