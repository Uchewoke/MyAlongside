"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Check, Gift, HeartHandshake, Ticket } from "lucide-react";
import { useAuthStore } from "@/store/useAuthStore";
import { api, money, useApiData, type Catalog, type PublicPlan, type PublicPrice } from "@/lib/monetization";
import { Disclaimer } from "./Shared";

const FEATURES: Record<string, string[]> = {
  FIRST_STEPS: ["Match within minutes", "Async chat with a Verified Peer mentor", "No card needed"],
  COMPANION: ["Unlimited async chat with a Certified mentor", "Switch mentors anytime", "Stay anonymous"],
  GUIDE: ["Everything in Companion", "A Credentialed Guide mentor", "Live sessions every month (video or voice, 45 min)"],
  JOURNEY_PASS: ["Companion for one hard season", "One payment, no auto-renew", "We'll check in near the end"],
};

function intervalSuffix(p: PublicPrice) {
  return p.interval === "MONTH" ? "/mo" : p.interval === "YEAR" ? "/yr" : "";
}

export default function PricingPage() {
  const params = useSearchParams();
  const token = useAuthStore((s) => s.token);
  const catalog = useApiData<Catalog>("/api/billing/catalog");
  const [picked, setPicked] = useState<string | null>(null);
  const [yearly, setYearly] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const plans = catalog.data?.plans ?? [];
  const byCode = (code: string) => plans.find((p) => p.code === code);
  const companion = byCode("COMPANION");
  const picker = useMemo(() => (companion?.prices ?? []).filter((p) => p.kind === "SUBSCRIPTION" && p.pickable), [companion]);
  const basePrice = picker.find((p) => p.isDefault) ?? picker[0];
  const yearlyPrice = companion?.prices.find((p) => p.kind === "SUBSCRIPTION" && p.interval === "YEAR");
  const chosen = yearly ? yearlyPrice : picker.find((p) => p.lookupKey === picked) ?? basePrice;

  async function checkout(lookupKey: string) {
    if (!token) {
      window.location.href = `/signup?next=${encodeURIComponent("/pricing")}`;
      return;
    }
    setBusy(lookupKey);
    setError(null);
    try {
      const { url } = await api<{ url: string }>("/api/billing/checkout", { method: "POST", body: { lookupKey } });
      window.location.href = url;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start checkout.");
      setBusy(null);
    }
  }

  if (catalog.loading) return <div className="py-24 text-center text-stone-400">Loading plans…</div>;

  if (!catalog.data?.enabled) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-20 text-center">
        <h1 className="text-3xl font-bold text-stone-900">Plans</h1>
        <p className="mt-3 text-stone-600">See your current options on the upgrade page.</p>
        <Link href="/dashboard/paywall" className="btn-primary mt-6">View options</Link>
      </main>
    );
  }

  const planCard = (plan: PublicPlan | undefined, body: React.ReactNode, cta: React.ReactNode, highlight = false) =>
    plan && (
      <div className={`card flex flex-col p-6 ${highlight ? "ring-2 ring-brand-500" : ""}`}>
        <h2 className="text-lg font-bold text-stone-900">{plan.name}</h2>
        <p className="mt-1 text-sm text-stone-600">{plan.description}</p>
        <div className="mt-4">{body}</div>
        <ul className="mt-4 flex-1 space-y-2 text-sm text-stone-700">
          {(FEATURES[plan.code] ?? []).map((f) => (
            <li key={f} className="flex gap-2"><Check className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand-600" aria-hidden />{f}</li>
          ))}
        </ul>
        <div className="mt-6">{cta}</div>
      </div>
    );

  const guidePrice = byCode("GUIDE")?.prices.find((p) => p.kind === "SUBSCRIPTION");
  const passPrice = byCode("JOURNEY_PASS")?.prices.find((p) => p.kind === "PASS");

  return (
    <main className="mx-auto max-w-6xl px-4 py-14">
      {params.get("canceled") && <p className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-center text-sm text-amber-800">Checkout was canceled. You haven&apos;t been charged.</p>}
      {params.get("donated") && <p className="mb-6 rounded-xl bg-emerald-50 px-4 py-3 text-center text-sm text-emerald-800">Thank you. Your gift funds a free month for someone who can&apos;t pay.</p>}

      <header className="mx-auto max-w-2xl text-center">
        <p className="text-sm font-semibold uppercase tracking-[0.2em] text-brand-600">Pay what fits, pay it forward</p>
        <h1 className="mt-2 text-4xl font-bold text-stone-900">Someone who&apos;s been there, for the price of a coffee</h1>
        {typeof catalog.data.monthsGiftedThisMonth === "number" && (
          <p className="mt-4 inline-flex items-center gap-2 rounded-full bg-brand-50 px-4 py-1.5 text-sm font-medium text-brand-700">
            <HeartHandshake className="h-4 w-4" aria-hidden /> {catalog.data.monthsGiftedThisMonth} months gifted this month
          </p>
        )}
      </header>

      {error && <p className="mx-auto mt-6 max-w-xl rounded-xl bg-rose-50 px-4 py-3 text-center text-sm text-rose-800" role="alert">{error}</p>}

      <div className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
        {planCard(
          byCode("FIRST_STEPS"),
          <p className="text-3xl font-bold text-stone-900">Free <span className="text-base font-medium text-stone-500">for 30 days</span></p>,
          <Link href={token ? "/find-mentor" : "/signup"} className="btn-secondary w-full justify-center">Start free</Link>
        )}

        {planCard(
          companion,
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-stone-600">
              <button type="button" onClick={() => setYearly(false)} className={`rounded-full px-3 py-1 ${!yearly ? "bg-stone-900 text-white" : "bg-stone-100"}`}>Monthly</button>
              {yearlyPrice && <button type="button" onClick={() => setYearly(true)} className={`rounded-full px-3 py-1 ${yearly ? "bg-stone-900 text-white" : "bg-stone-100"}`}>Yearly</button>}
            </div>
            {yearly && yearlyPrice ? (
              <p className="mt-3 text-3xl font-bold text-stone-900">{money(yearlyPrice.amountCents)}<span className="text-base font-medium text-stone-500">/yr</span></p>
            ) : (
              <fieldset className="mt-3">
                <legend className="text-xs font-medium text-stone-600">Choose your price — same features at every level</legend>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {picker.map((p) => (
                    <label key={p.lookupKey} className={`cursor-pointer rounded-xl border px-2 py-2 text-center text-sm font-semibold ${chosen?.lookupKey === p.lookupKey ? "border-brand-500 bg-brand-50 text-brand-700" : "border-stone-200 text-stone-700"}`}>
                      <input type="radio" name="companion-price" className="sr-only" checked={chosen?.lookupKey === p.lookupKey} onChange={() => setPicked(p.lookupKey)} />
                      {money(p.amountCents)}
                    </label>
                  ))}
                </div>
                {basePrice && <p className="mt-2 text-xs text-stone-500">Pay what fits. Anything above {money(basePrice.amountCents)} funds a free month for someone who can&apos;t pay.</p>}
              </fieldset>
            )}
          </div>,
          <button type="button" className="btn-primary w-full justify-center" disabled={!chosen || busy !== null} onClick={() => chosen && void checkout(chosen.lookupKey)}>
            {busy && busy === chosen?.lookupKey ? "Redirecting…" : `Choose Companion${chosen ? ` · ${money(chosen.amountCents)}${intervalSuffix(chosen)}` : ""}`}
          </button>,
          true
        )}

        {planCard(
          byCode("GUIDE"),
          guidePrice ? <p className="text-3xl font-bold text-stone-900">{money(guidePrice.amountCents)}<span className="text-base font-medium text-stone-500">/mo</span></p> : null,
          <button type="button" className="btn-secondary w-full justify-center" disabled={!guidePrice || busy !== null} onClick={() => guidePrice && void checkout(guidePrice.lookupKey)}>
            {busy === guidePrice?.lookupKey ? "Redirecting…" : "Choose Guide"}
          </button>
        )}

        {planCard(
          byCode("JOURNEY_PASS"),
          passPrice ? <p className="text-3xl font-bold text-stone-900">{money(passPrice.amountCents, { whole: true })} <span className="text-base font-medium text-stone-500">once · {passPrice.durationDays} days</span></p> : null,
          <button type="button" className="btn-secondary w-full justify-center" disabled={!passPrice || busy !== null} onClick={() => passPrice && void checkout(passPrice.lookupKey)}>
            {busy === passPrice?.lookupKey ? "Redirecting…" : "Get the Journey Pass"}
          </button>
        )}
      </div>

      <div className="mt-12 grid gap-5 md:grid-cols-3">
        <Link href="/pricing/gift" className="card flex gap-3 p-5 hover:ring-1 hover:ring-brand-200">
          <Gift className="h-6 w-6 text-brand-600" aria-hidden />
          <div>
            <h3 className="font-semibold text-stone-900">Gift a Companion</h3>
            <p className="text-sm text-stone-600">Give 1, 3 or 6 months. They stay anonymous to you.</p>
          </div>
        </Link>
        <Link href="/redeem" className="card flex gap-3 p-5 hover:ring-1 hover:ring-brand-200">
          <Ticket className="h-6 w-6 text-brand-600" aria-hidden />
          <div>
            <h3 className="font-semibold text-stone-900">Have a code?</h3>
            <p className="text-sm text-stone-600">Redeem a gift or a code from your attorney, mediator, church or employer.</p>
          </div>
        </Link>
        <ScholarshipAndDonate signedIn={Boolean(token)} />
      </div>

      <Disclaimer className="mx-auto mt-12 max-w-3xl" />
    </main>
  );
}

function ScholarshipAndDonate({ signedIn }: { signedIn: boolean }) {
  const [mode, setMode] = useState<"none" | "request" | "donate">("none");
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("10");
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setResult(null);
    try {
      if (mode === "request") {
        const r = await api<{ status: string }>("/api/billing/scholarships", { method: "POST", body: { reason } });
        setResult(r.status === "APPROVED" ? "You've been gifted a free month of Companion. Welcome." : "Thanks — we'll review your request soon and email you.");
      } else {
        const { url } = await api<{ url: string }>("/api/billing/donate", { method: "POST", body: { amountCents: Math.round(parseFloat(amount) * 100) } });
        window.location.href = url;
      }
    } catch (e) {
      setResult(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card p-5">
      <h3 className="flex items-center gap-2 font-semibold text-stone-900"><HeartHandshake className="h-5 w-5 text-brand-600" aria-hidden />Pay It Forward</h3>
      <p className="mt-1 text-sm text-stone-600">Can&apos;t pay right now? Ask for a free month. Want to help? Fund one.</p>
      {!signedIn ? (
        <Link href="/signup" className="btn-ghost mt-3 px-0">Sign up to request or give</Link>
      ) : mode === "none" ? (
        <div className="mt-3 flex gap-2">
          <button type="button" className="btn-secondary px-3 py-2" onClick={() => setMode("request")}>Request a month</button>
          <button type="button" className="btn-secondary px-3 py-2" onClick={() => setMode("donate")}>Donate</button>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {mode === "request" ? (
            <>
              <label className="text-xs text-stone-600" htmlFor="scholarship-reason">In a sentence or two, what&apos;s going on? (just for our team)</label>
              <textarea id="scholarship-reason" className="input-field h-20" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
            </>
          ) : (
            <>
              <label className="text-xs text-stone-600" htmlFor="donation-amount">Amount (USD)</label>
              <input id="donation-amount" className="input-field" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </>
          )}
          <button type="button" className="btn-primary px-4 py-2" disabled={busy} onClick={() => void submit()}>{busy ? "Sending…" : mode === "request" ? "Send request" : "Continue to payment"}</button>
          {result && <p className="text-sm text-stone-700" role="status">{result}</p>}
        </div>
      )}
    </div>
  );
}
