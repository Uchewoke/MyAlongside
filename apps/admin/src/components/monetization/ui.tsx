"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * Shared helpers for the monetization admin pages.
 * mApi() calls the same-origin proxy (/api/monetization/*). If the backend
 * asks for step-up MFA, it prompts for a fresh authenticator code and retries once.
 */
export async function mApi<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const send = (stepUp?: string) =>
    fetch(`/api/monetization/${path}`, {
      method: init.method ?? "GET",
      headers: { "Content-Type": "application/json", ...(stepUp ? { "x-stepup-code": stepUp } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
    });
  let res = await send();
  let data = await res.json().catch(() => ({}));
  if (res.status === 401 && data?.stepUpHeader) {
    const code = window.prompt("This action needs a fresh code from your authenticator app:");
    if (!code) throw new Error("Step-up verification canceled.");
    res = await send(code.trim());
    data = await res.json().catch(() => ({}));
  }
  if (!res.ok) throw new Error(data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

export function useApi<T = any>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setData(await mApi<T>(path));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload };
}

/** Runs a mutation, surfaces errors, then reloads. */
export function useAction(reload: () => Promise<void> | void) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  /** okText may be derived from the result (e.g. "approved" vs "closed: already covered"). */
  const run = async <T,>(fn: () => Promise<T>, okText: string | ((result: T) => string) = "Saved.") => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await fn();
      setMessage({ kind: "ok", text: typeof okText === "function" ? okText(result) : okText });
      await reload();
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof Error ? e.message : "Something went wrong." });
    } finally {
      setBusy(false);
    }
  };
  return { busy, message, run };
}

export const money = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? "—" : `${cents < 0 ? "-" : ""}$${(Math.abs(cents) / 100).toFixed(2)}`;

export const date = (v: string | Date | null | undefined) => (v ? new Date(v).toLocaleDateString() : "—");

export function PageHeader({ eyebrow, title, children }: { eyebrow: string; title: string; children?: React.ReactNode }) {
  return (
    <header className="max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.2em] text-emerald-700">{eyebrow}</p>
      <h1 className="mt-2 text-3xl font-semibold text-slate-950">{title}</h1>
      {children ? <div className="mt-3 max-w-3xl text-sm text-slate-600">{children}</div> : null}
    </header>
  );
}

export function Card({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-950">{value}</p>
      {hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

export function Table({ head, rows, empty = "Nothing here yet." }: { head: string[]; rows: React.ReactNode[][]; empty?: string }) {
  if (!rows.length) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-500">
            {head.map((h) => (
              <th key={h} className="py-2 pr-4 font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-slate-100 align-top">
              {r.map((c, j) => (
                <td key={j} className="py-2 pr-4 text-slate-700">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Button({ children, onClick, disabled, tone = "dark" }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; tone?: "dark" | "light" | "danger" }) {
  const tones = {
    dark: "bg-slate-950 text-white hover:bg-slate-800",
    light: "border border-slate-300 text-slate-700 hover:bg-slate-50",
    danger: "bg-rose-600 text-white hover:bg-rose-700",
  };
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${tones[tone]}`}>
      {children}
    </button>
  );
}

export function Notice({ message }: { message: { kind: "ok" | "error"; text: string } | null }) {
  if (!message) return null;
  return (
    <p role="status" className={`rounded-xl px-3 py-2 text-sm ${message.kind === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
      {message.text}
    </p>
  );
}

export function Loading({ loading, error }: { loading: boolean; error: string }) {
  if (error) return <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>;
  if (loading) return <p className="text-sm text-slate-500">Loading…</p>;
  return null;
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
      {label}
      {children}
    </label>
  );
}

export const inputClass = "rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-900";
