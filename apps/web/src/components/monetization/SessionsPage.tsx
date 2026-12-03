"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Mic, Video } from "lucide-react";
import { useAuthStore } from "@/store/useAuthStore";
import { api, useApiData } from "@/lib/monetization";
import { Disclaimer } from "./Shared";

interface Session {
  id: string;
  role: "mentor" | "mentee";
  otherName: string;
  startsAt: string;
  durationMinutes: number;
  mode: "VIDEO" | "VOICE";
  status: string;
  actualMinutes: number | null;
  mentorConfirmedAt: string | null;
  menteeConfirmedAt: string | null;
  autoConfirmAt: string | null;
  joinOpensAt: string;
  joinClosesAt: string;
}

const fmt = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function SessionsPage() {
  const user = useAuthStore((s) => s.user);
  const sessions = useApiData<{ sessions: Session[] }>("/api/billing/live/sessions");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const now = useNow();

  const act = async (fn: () => Promise<unknown>, text: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text });
      await sessions.reload();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Something went wrong." });
    }
  };

  async function join(id: string) {
    // Open the tab synchronously (popup blockers), then point it at the personal link.
    const tab = window.open("about:blank", "_blank");
    try {
      const { url } = await api<{ url: string }>(`/api/billing/live/sessions/${id}/join`, { method: "POST" });
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.location.href = url;
      }
    } catch (e) {
      tab?.close();
      setMsg({ ok: false, text: e instanceof Error ? e.message : "Couldn't open the call." });
    }
  }

  if (sessions.status === 404) return <div className="p-8 text-stone-600">Live sessions aren&apos;t available yet.</div>;
  const list = sessions.data?.sessions ?? [];
  const upcoming = list.filter((s) => s.status === "BOOKED").sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  const past = list.filter((s) => s.status !== "BOOKED");
  const isMentor = user?.role === "MENTOR";

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-bold text-stone-900"><CalendarClock className="h-6 w-6 text-brand-600" aria-hidden />Live sessions</h1>
        <p className="mt-1 text-sm text-stone-600">45-minute video or voice sessions. The call opens 10 minutes before the start, and only the two of you can join. Sessions are never recorded.</p>
      </header>
      {msg && <p className={`rounded-xl px-4 py-3 text-sm ${msg.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`} role="status">{msg.text}</p>}

      <section className="card p-5">
        <h2 className="font-semibold text-stone-900">Upcoming</h2>
        {sessions.loading ? <p className="mt-2 text-sm text-stone-400">Loading…</p> : upcoming.length === 0 ? <p className="mt-2 text-sm text-stone-500">Nothing booked yet.</p> : (
          <ul className="mt-3 divide-y divide-stone-100">
            {upcoming.map((s) => {
              const open = now >= Date.parse(s.joinOpensAt) && now <= Date.parse(s.joinClosesAt);
              const started = now >= Date.parse(s.startsAt);
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="flex items-center gap-1.5 text-sm font-medium text-stone-900">
                      {s.mode === "VIDEO" ? <Video className="h-4 w-4" aria-hidden /> : <Mic className="h-4 w-4" aria-hidden />}
                      {fmt(s.startsAt)} · with {s.otherName}
                    </p>
                    <p className="text-xs text-stone-500">
                      {s.mentorConfirmedAt ? (s.role === "mentee" ? `Your mentor confirmed ${s.actualMinutes} min. Confirm it, or dispute it before ${fmt(s.autoConfirmAt!)}.` : "You confirmed — waiting for your mentee.") : open ? "Open now" : `Opens ${fmt(s.joinOpensAt)}`}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {open && <button type="button" className="btn-primary px-4 py-2" onClick={() => void join(s.id)}>Join call</button>}
                    {!started && <button type="button" className="btn-ghost" onClick={() => { if (window.confirm(s.role === "mentee" && Date.parse(s.startsAt) - now < 86_400_000 ? "Canceling within 24 hours still uses this session from your monthly allowance. Cancel anyway?" : "Cancel this session?")) void act(() => api(`/api/billing/live/sessions/${s.id}/cancel`, { method: "POST" }), "Session canceled."); }}>Cancel</button>}
                    {started && s.role === "mentor" && !s.mentorConfirmedAt && (
                      <button type="button" className="btn-secondary px-3 py-2" onClick={() => { const m = Number(window.prompt("How many minutes did the session run?", String(s.durationMinutes))); if (m > 0) void act(() => api(`/api/billing/live/sessions/${s.id}/confirm`, { method: "POST", body: { actualMinutes: m } }), "Thanks — confirmed."); }}>Confirm it happened</button>
                    )}
                    {s.role === "mentee" && s.mentorConfirmedAt && (
                      <>
                        <button type="button" className="btn-secondary px-3 py-2" onClick={() => void act(() => api(`/api/billing/live/sessions/${s.id}/confirm`, { method: "POST", body: {} }), "Confirmed. Thank you.")}>Confirm</button>
                        <button type="button" className="btn-ghost" onClick={() => { const reason = window.prompt("What happened?"); if (reason && reason.length >= 5) void act(() => api(`/api/billing/live/sessions/${s.id}/dispute`, { method: "POST", body: { reason } }), "Thanks — our team will look into it."); }}>Dispute</button>
                      </>
                    )}
                    {started && !s.mentorConfirmedAt && (
                      <button type="button" className="btn-ghost" onClick={() => { if (window.confirm(`Report that ${s.otherName} didn't show up?`)) void act(() => api(`/api/billing/live/sessions/${s.id}/no-show`, { method: "POST" }), "Reported."); }}>They didn&apos;t show</button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {isMentor ? <AvailabilityEditor mentorId={user!.id} /> : <BookSession onBooked={() => void sessions.reload()} />}

      {past.length > 0 && (
        <section className="card p-5">
          <h2 className="font-semibold text-stone-900">Past</h2>
          <ul className="mt-2 space-y-1 text-sm text-stone-700">
            {past.map((s) => <li key={s.id}>{fmt(s.startsAt)} · {s.otherName} · {s.status.replace(/_/g, " ").toLowerCase()}{s.actualMinutes ? ` · ${s.actualMinutes} min` : ""}</li>)}
          </ul>
        </section>
      )}
      <Disclaimer />
    </div>
  );
}

function BookSession({ onBooked }: { onBooked: () => void }) {
  const me = useApiData<any>("/api/billing/me");
  const matches = useApiData<any[]>("/api/matches");
  const mentors = useMemo(() => (matches.data ?? []).filter((m) => m.status === "ACTIVE").map((m) => m.mentor), [matches.data]);
  const [mentorId, setMentorId] = useState<string>("");
  const [mode, setMode] = useState<"VIDEO" | "VOICE">("VIDEO");
  const [slot, setSlot] = useState<string>("");
  const slots = useApiData<{ slots: string[] }>(mentorId ? `/api/billing/live/slots/${mentorId}` : null);
  const [msg, setMsg] = useState<string | null>(null);
  const ent = me.data?.entitlements;

  useEffect(() => {
    if (!mentorId && mentors.length === 1) setMentorId(mentors[0].id);
  }, [mentors, mentorId]);

  if (ent && !ent.entitlements?.canBookLive) {
    return (
      <section className="card p-5">
        <h2 className="font-semibold text-stone-900">Book a session</h2>
        <p className="mt-2 text-sm text-stone-600">Live sessions come with the Guide plan. <Link href="/pricing" className="font-semibold text-brand-700 underline">See plans</Link></p>
      </section>
    );
  }

  const byDay = (slots.data?.slots ?? []).reduce<Record<string, string[]>>((acc, iso) => {
    const day = new Date(iso).toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
    (acc[day] ??= []).push(iso);
    return acc;
  }, {});

  return (
    <section className="card p-5">
      <h2 className="font-semibold text-stone-900">Book a session</h2>
      {ent && <p className="mt-1 text-sm text-stone-600">{ent.liveSessionsRemaining} of {ent.entitlements.liveSessionsPerMonth} left this billing period.</p>}
      {mentors.length === 0 ? (
        <p className="mt-3 text-sm text-stone-600">Connect with a Credentialed Guide first. <Link href="/find-mentor" className="font-semibold text-brand-700 underline">Find your Guide</Link></p>
      ) : (
        <div className="mt-4 space-y-4">
          {mentors.length > 1 && (
            <select className="input-field" value={mentorId} onChange={(e) => { setMentorId(e.target.value); setSlot(""); }} aria-label="Mentor">
              <option value="">Choose your Guide…</option>
              {mentors.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          )}
          <div className="flex gap-2" role="radiogroup" aria-label="Session type">
            {(["VIDEO", "VOICE"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={`rounded-full px-3 py-1 text-sm ${mode === m ? "bg-stone-900 text-white" : "bg-stone-100 text-stone-700"}`}>
                {m === "VIDEO" ? "Video" : "Voice only"}
              </button>
            ))}
          </div>
          {mentorId && (slots.loading ? <p className="text-sm text-stone-400">Finding open times…</p> : Object.keys(byDay).length === 0 ? (
            <p className="text-sm text-stone-600">No open times in the next two weeks. Message your Guide to find a time.</p>
          ) : (
            <div className="max-h-80 space-y-3 overflow-y-auto pr-1">
              {Object.entries(byDay).map(([day, times]) => (
                <div key={day}>
                  <p className="text-xs font-semibold uppercase tracking-wide text-stone-500">{day}</p>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {times.map((iso) => (
                      <button key={iso} type="button" onClick={() => setSlot(iso)} className={`rounded-lg border px-2.5 py-1 text-sm ${slot === iso ? "border-brand-500 bg-brand-50 text-brand-700" : "border-stone-200 text-stone-700"}`}>
                        {new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
          {msg && <p className="text-sm text-stone-700" role="status">{msg}</p>}
          <button
            type="button"
            className="btn-primary"
            disabled={!slot || !mentorId}
            onClick={() =>
              void api("/api/billing/live/sessions", { method: "POST", body: { mentorId, startsAt: slot, mode } })
                .then(() => {
                  setMsg("Booked. We'll remind you the day before and an hour before.");
                  setSlot("");
                  onBooked();
                  void slots.reload();
                  void me.reload();
                })
                .catch((e) => setMsg(e.message))
            }
          >
            Book {slot ? fmt(slot) : "session"}
          </button>
        </div>
      )}
    </section>
  );
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const fromHHMM = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return h * 60 + m;
};

function AvailabilityEditor({ mentorId }: { mentorId: string }) {
  const current = useApiData<{ windows: { weekday: number; startMinute: number; endMinute: number; timezone: string }[] }>(`/api/billing/live/availability/${mentorId}`);
  const tz = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";
  const [rows, setRows] = useState<{ weekday: number; start: string; end: string }[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const list = rows ?? (current.data?.windows ?? []).map((w) => ({ weekday: w.weekday, start: toHHMM(w.startMinute), end: toHHMM(w.endMinute) }));

  return (
    <section className="card p-5">
      <h2 className="font-semibold text-stone-900">Your weekly availability</h2>
      <p className="mt-1 text-xs text-stone-500">Times are in {tz}. Guide mentees can book 45-minute sessions inside these windows, at least 2 hours ahead.</p>
      <div className="mt-3 space-y-2">
        {list.map((r, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select className="input-field w-40 py-2" value={r.weekday} onChange={(e) => setRows(list.map((x, j) => (j === i ? { ...x, weekday: Number(e.target.value) } : x)))} aria-label="Day">
              {DAYS.map((d, n) => <option key={d} value={n}>{d}</option>)}
            </select>
            <input type="time" className="input-field w-32 py-2" value={r.start} onChange={(e) => setRows(list.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} aria-label="From" />
            <span className="text-sm text-stone-500">to</span>
            <input type="time" className="input-field w-32 py-2" value={r.end} onChange={(e) => setRows(list.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} aria-label="To" />
            <button type="button" className="btn-ghost" onClick={() => setRows(list.filter((_, j) => j !== i))}>Remove</button>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn-secondary px-3 py-2" onClick={() => setRows([...list, { weekday: 1, start: "18:00", end: "20:00" }])}>Add a window</button>
        <button
          type="button"
          className="btn-primary px-4 py-2"
          onClick={() =>
            void api("/api/billing/live/availability", {
              method: "PUT",
              body: { windows: list.map((r) => ({ weekday: r.weekday, startMinute: fromHHMM(r.start), endMinute: fromHHMM(r.end), timezone: tz })) },
            })
              .then(() => {
                setMsg("Availability saved.");
                setRows(null);
                void current.reload();
              })
              .catch((e) => setMsg(e.message))
          }
        >
          Save availability
        </button>
      </div>
      {msg && <p className="mt-2 text-sm text-stone-700" role="status">{msg}</p>}
    </section>
  );
}
