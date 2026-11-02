"use client";
// AI Operations Manager: live counts-only health snapshot + a read-only chat
// that answers from that snapshot. It cannot change any data.

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUp, ClipboardList, Loader2, RefreshCw, ShieldCheck } from "lucide-react";

interface Unavailable {
  available: false;
  reason: string;
}

interface Snapshot {
  generatedAt: string;
  users: { total: number; byRole: Record<string, number>; new7d: number; new30d: number; banned: number };
  mentors: { active: number; acceptingNewSeekers: number };
  mentorApplications: { total: number; byStatus: Record<string, number>; new7d: number };
  reports: { byStatus: Record<string, number>; openOldestAgeHours: number | null };
  matches: { byStatus: Record<string, number>; new7d: number };
  adminActivity: { pendingRoleChanges: number; activeImpersonations: number };
  subscriptions: Unavailable;
  revenue: Unavailable;
}

interface BriefingSection {
  key: string;
  title: string;
  items: { label: string; value: string }[];
  unavailable?: string;
}

interface Briefing {
  generatedAt: string;
  sections: BriefingSection[];
  recommendations: { title: string; why: string; where: string }[];
  recommendationsSource: "claude" | "rules";
}

interface Msg {
  role: "user" | "assistant";
  content: string;
  truncated?: boolean;
}

const STARTERS = [
  "Give me a morning briefing: what needs attention today?",
  "Are there any safety concerns I should handle first?",
  "How is mentor recruitment going, and what's the next step?",
  "Summarize growth over the last 7 and 30 days.",
  "What is our monthly recurring revenue?",
];

function formatAge(hours: number | null): string {
  if (hours == null) return "none open";
  if (hours < 48) return `${hours}h oldest`;
  return `${Math.round(hours / 24)}d oldest`;
}

export function OpsManager() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [briefingLoading, setBriefingLoading] = useState(false);
  const [briefingError, setBriefingError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setRefreshing(true);
    setSnapshotError(null);
    try {
      const res = await fetch("/api/ops/snapshot", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not load snapshot.");
      setSnapshot(data.snapshot as Snapshot);
    } catch (e) {
      setSnapshotError(e instanceof Error ? e.message : "Could not load snapshot.");
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading]);

  async function send(text: string) {
    if (loading) return;
    const history: Msg[] = [...messages, { role: "user", content: text }];
    setMessages(history);
    setLoading(true);
    try {
      const res = await fetch("/api/ops/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Request failed.");
      setMessages([...history, { role: "assistant", content: data.text as string, truncated: data.truncated === true }]);
    } catch (e) {
      setMessages([...history, { role: "assistant", content: e instanceof Error ? e.message : "Something went wrong." }]);
    } finally {
      setLoading(false);
    }
  }

  async function generateBriefing() {
    setBriefingLoading(true);
    setBriefingError(null);
    try {
      const res = await fetch("/api/ops/briefing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not build the briefing.");
      setBriefing(data as Briefing);
    } catch (e) {
      setBriefingError(e instanceof Error ? e.message : "Could not build the briefing.");
    } finally {
      setBriefingLoading(false);
    }
  }

  function submit() {
    const t = input.trim();
    if (!t) return;
    setInput("");
    void send(t);
  }

  const openReports = snapshot?.reports.byStatus.OPEN ?? 0;
  const tiles = snapshot
    ? [
        { label: "Users", value: snapshot.users.total, sub: `+${snapshot.users.new7d} this week` },
        { label: "Active mentors", value: snapshot.mentors.active, sub: `${snapshot.mentors.acceptingNewSeekers} accepting new seekers` },
        { label: "Open reports", value: openReports, sub: formatAge(snapshot.reports.openOldestAgeHours), alert: openReports > 0 },
        { label: "Mentor applications", value: snapshot.mentorApplications.total, sub: `+${snapshot.mentorApplications.new7d} this week` },
        { label: "Active matches", value: snapshot.matches.byStatus.ACTIVE ?? 0, sub: `+${snapshot.matches.new7d} new this week` },
        { label: "Pending role changes", value: snapshot.adminActivity.pendingRoleChanges, sub: `${snapshot.adminActivity.activeImpersonations} active impersonations` },
      ]
    : [];

  return (
    <main className="p-2 md:p-4">
      <header className="mb-6 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <p className="text-sm font-medium text-sky-700">MyAlongside Admin</p>
          <h1 className="text-3xl font-semibold text-slate-900">AI Operations Manager</h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600">
            <ShieldCheck size={15} className="text-emerald-600" />
            Read-only. Works from counts only — no names, emails, stories or messages.
          </p>
        </div>
        <div className="flex gap-2 self-start">
          <button
            type="button"
            onClick={() => void generateBriefing()}
            disabled={briefingLoading}
            className="inline-flex items-center gap-2 rounded-xl bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
          >
            {briefingLoading ? <Loader2 size={15} className="animate-spin" /> : <ClipboardList size={15} />}
            {briefingLoading ? "Preparing…" : "Generate briefing"}
          </button>
          <button
            type="button"
            onClick={() => void loadSnapshot()}
            disabled={refreshing}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-white disabled:opacity-60"
          >
            <RefreshCw size={15} className={refreshing ? "animate-spin" : ""} />
            Refresh
          </button>
        </div>
      </header>

      {snapshotError && (
        <p className="mb-4 rounded-xl bg-red-50 p-3 text-sm text-red-700 ring-1 ring-red-200">{snapshotError}</p>
      )}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {tiles.map((t) => (
          <article key={t.label} className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
            <p className="text-sm text-slate-500">{t.label}</p>
            <p className={`mt-2 text-3xl font-semibold ${t.alert ? "text-amber-600" : "text-slate-900"}`}>{t.value.toLocaleString()}</p>
            <p className="mt-2 text-sm text-slate-600">{t.sub}</p>
          </article>
        ))}
        {!snapshot && !snapshotError &&
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-[118px] animate-pulse rounded-2xl bg-white/70 ring-1 ring-slate-200" />
          ))}
      </section>
      {snapshot && (
        <>
          <section className="mt-4 grid gap-4 lg:grid-cols-3">
            <article className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
              <p className="text-sm text-slate-500">Mentor applications by status</p>
              <ul className="mt-3 space-y-1 text-sm text-slate-700">
                {["NEW", "QUALIFIED", "NOT_READY", "CONTACTED", "CONVERTED"].map((st) => (
                  <li key={st} className="flex justify-between">
                    <span>{st.replace("_", " ").toLowerCase()}</span>
                    <span className="font-medium">{snapshot.mentorApplications.byStatus[st] ?? 0}</span>
                  </li>
                ))}
              </ul>
            </article>
            {(
              [
                ["Paid subscriptions", snapshot.subscriptions],
                ["Monthly recurring revenue", snapshot.revenue],
              ] as const
            ).map(([label, m]) => (
              <article key={label} className="rounded-2xl bg-slate-50 p-5 ring-1 ring-dashed ring-slate-300">
                <p className="text-sm text-slate-500">{label}</p>
                <p className="mt-2 text-lg font-semibold text-slate-700">Not available yet</p>
                <p className="mt-2 text-xs text-slate-500">{m.reason}</p>
              </article>
            ))}
          </section>
          <p className="mt-2 text-xs text-slate-500">Snapshot taken {new Date(snapshot.generatedAt).toLocaleString()}</p>
        </>
      )}

      {briefingError && (
        <p className="mt-6 rounded-xl bg-red-50 p-3 text-sm text-red-700 ring-1 ring-red-200">{briefingError}</p>
      )}

      {briefing && (
        <section className="mt-6 rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200" aria-label="Operations briefing">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-xl font-semibold text-slate-900">Operations briefing</h2>
            <p className="text-xs text-slate-500">{new Date(briefing.generatedAt).toLocaleString()}</p>
          </div>

          <div className="mt-4 divide-y divide-slate-200 rounded-xl ring-1 ring-slate-200">
            {briefing.sections.map((sec) => (
              <div key={sec.key} className="grid gap-2 p-4 md:grid-cols-[160px_1fr]">
                <h3 className="text-sm font-semibold text-slate-900">{sec.title}</h3>
                <div>
                  {sec.items.length > 0 && (
                    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                      {sec.items.map((it) => (
                        <div key={it.label} className="flex justify-between gap-3">
                          <dt className="text-slate-600">{it.label}</dt>
                          <dd className="font-medium text-slate-900">{it.value}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  {sec.unavailable && (
                    <p className={`text-xs text-slate-500 ${sec.items.length > 0 ? "mt-2" : ""}`}>{sec.unavailable}</p>
                  )}
                </div>
              </div>
            ))}

            <div className="grid gap-2 p-4 md:grid-cols-[160px_1fr]">
              <h3 className="text-sm font-semibold text-slate-900">Recommendations</h3>
              <div>
                <ol className="space-y-3 text-sm">
                  {briefing.recommendations.map((r, i) => (
                    <li key={i}>
                      <p className="font-medium text-slate-900">
                        {i + 1}. {r.title} <span className="font-normal text-slate-500">→ {r.where}</span>
                      </p>
                      <p className="text-slate-600">{r.why}</p>
                    </li>
                  ))}
                </ol>
                <p className="mt-3 text-xs text-slate-500">
                  {briefing.recommendationsSource === "claude"
                    ? "Suggested by the AI from the figures above. A person decides and acts."
                    : "AI suggestions were unavailable, so these come from fixed rules. A person decides and acts."}
                </p>
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="mt-6 flex h-[520px] flex-col rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
        <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto p-5">
          {messages.length === 0 ? (
            <div>
              <p className="text-sm text-slate-600">Ask about the health of the platform. Try:</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {STARTERS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => void send(s)}
                    disabled={loading}
                    className="rounded-full border border-slate-300 px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                <div
                  className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                    m.role === "user" ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-900"
                  }`}
                >
                  {m.content}
                  {m.truncated && (
                    <p className="mt-2 text-xs italic text-slate-500">This answer was cut off — ask a narrower question or say &quot;continue&quot;.</p>
                  )}
                </div>
              </div>
            ))
          )}
          {loading && (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 size={15} className="animate-spin" /> Reviewing the snapshot…
            </div>
          )}
        </div>

        <form
          className="flex gap-2 border-t border-slate-200 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            maxLength={4000}
            placeholder="Ask the Operations Manager…"
            className="flex-1 rounded-xl border border-slate-300 px-4 py-2 text-sm outline-none focus:border-sky-600"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            aria-label="Send"
            className="rounded-xl bg-slate-950 px-3 text-white disabled:opacity-40"
          >
            <ArrowUp size={18} />
          </button>
        </form>
      </section>
    </main>
  );
}
