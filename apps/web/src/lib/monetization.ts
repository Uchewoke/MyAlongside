"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api-client";

/**
 * Client helpers for pricing / payouts / credentialing pages. Prices, rates
 * and thresholds always come from the API (backend config) — never from here.
 */

export const DISCLAIMER =
  "MyAlongside mentors offer peer support from lived experience. This is not a substitute for professional care. In crisis, call or text 988 or call 911.";

export async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await apiFetch(path, {
    method: init.method ?? "GET",
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(typeof data?.error === "string" ? data.error : `Request failed (${res.status})`, res.status, data);
  return data as T;
}

export function useApiData<T = any>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(Boolean(path));

  const reload = useCallback(async () => {
    if (!path) return;
    setLoading(true);
    setError(null);
    try {
      setData(await api<T>(path));
      setStatus(200);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setStatus(e instanceof ApiError ? e.status : null);
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, status, loading, reload };
}

export const money = (cents: number | null | undefined, opts: { whole?: boolean } = {}) => {
  if (cents === null || cents === undefined) return "—";
  const v = Math.abs(cents) / 100;
  const s = opts.whole && Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
  return cents < 0 ? `-${s}` : s;
};

export interface PublicPrice {
  lookupKey: string;
  plan: string;
  kind: "SUBSCRIPTION" | "GIFT" | "PASS";
  amountCents: number;
  interval: "MONTH" | "YEAR" | "ONE_TIME";
  label: string;
  months: number | null;
  durationDays: number | null;
  pickable: boolean;
  isDefault: boolean;
}

export interface PublicPlan {
  code: "FIRST_STEPS" | "COMPANION" | "GUIDE" | "JOURNEY_PASS";
  name: string;
  description: string;
  entitlements: { liveSessionsPerMonth: number };
  prices: PublicPrice[];
}

export interface Catalog {
  enabled: boolean;
  plans: PublicPlan[];
  monthsGiftedThisMonth?: number;
  disclaimer: string;
}

export type Features = { pricing_v2: boolean; credentialing_v2: boolean; mentor_payouts: boolean };
const NO_FEATURES: Features = { pricing_v2: false, credentialing_v2: false, mentor_payouts: false };
let featuresCache: Promise<Features> | null = null;

/** Feature flags from the backend (cached per page load). Defaults to all-off on any error. */
export function useFeatures(): Features {
  const [features, setFeatures] = useState<Features>(NO_FEATURES);
  useEffect(() => {
    featuresCache ??= apiFetch("/api/billing/features", { skipAuthRetry: true })
      .then((r) => (r.ok ? r.json() : NO_FEATURES))
      .catch(() => NO_FEATURES);
    let live = true;
    featuresCache.then((f) => live && setFeatures({ ...NO_FEATURES, ...f }));
    return () => {
      live = false;
    };
  }, []);
  return features;
}
