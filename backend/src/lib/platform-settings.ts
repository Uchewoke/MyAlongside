/**
 * Runtime config + feature flags.
 *
 * - `getMonetizationConfig()` = defaults from config/monetization.ts deep-merged
 *   with the admin-edited `PlatformSetting["monetization"]` override.
 * - `isFeatureEnabled(flag)` = PlatformSetting["flag:<name>"] if set, else env
 *   FEATURE_<NAME>=true, else false. All flags default OFF.
 *
 * Values are cached for a short TTL so hot paths (message send, mentor list)
 * don't hit the DB every request.
 */

import {
  DEFAULT_MONETIZATION_CONFIG,
  FEATURE_FLAGS,
  type FeatureFlag,
  type MonetizationConfig,
} from "../config/monetization";
import { withRls, SYSTEM, type Tx } from "./rls";

const TTL_MS = 30_000;
let cache: { at: number; settings: Map<string, unknown> } | null = null;

type PlainObject = Record<string, unknown>;

function isPlainObject(v: unknown): v is PlainObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Deep merge; arrays and scalars in `override` replace the default wholesale. */
export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : (override as T));
  }
  const out: PlainObject = { ...(base as PlainObject) };
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined) continue;
    out[k] = k in out ? deepMerge(out[k], v) : v;
  }
  return out as T;
}

async function loadSettings(): Promise<Map<string, unknown>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.settings;
  try {
    const rows = await withRls(SYSTEM, (tx) => tx.platformSetting.findMany());
    const settings = new Map(rows.map((r: { key: string; value: unknown }) => [r.key, r.value]));
    cache = { at: Date.now(), settings };
    return settings;
  } catch (err) {
    // Table missing (migration not yet applied) or DB hiccup: fall back to defaults/env.
    console.error("[settings] Falling back to defaults:", (err as Error).message);
    return cache?.settings ?? new Map();
  }
}

export function invalidateSettingsCache(): void {
  cache = null;
}

export async function getMonetizationConfig(): Promise<MonetizationConfig> {
  const settings = await loadSettings();
  return deepMerge(DEFAULT_MONETIZATION_CONFIG, settings.get("monetization"));
}

function envFlag(flag: FeatureFlag): boolean {
  return process.env[`FEATURE_${flag.toUpperCase()}`] === "true";
}

export async function isFeatureEnabled(flag: FeatureFlag): Promise<boolean> {
  const settings = await loadSettings();
  const stored = settings.get(`flag:${flag}`);
  if (typeof stored === "boolean") return stored;
  return envFlag(flag);
}

export async function getAllFlags(): Promise<Record<FeatureFlag, boolean>> {
  const entries = await Promise.all(FEATURE_FLAGS.map(async (f) => [f, await isFeatureEnabled(f)] as const));
  return Object.fromEntries(entries) as Record<FeatureFlag, boolean>;
}

export async function setPlatformSetting(tx: Tx, key: string, value: unknown, updatedById: string): Promise<void> {
  await tx.platformSetting.upsert({
    where: { key },
    create: { key, value: value as any, updatedById },
    update: { value: value as any, updatedById },
  });
  invalidateSettingsCache();
}
