"use client";

import { useState } from "react";
import { Button, Card, Field, Loading, Notice, Table, inputClass, mApi, money, useAction, useApi } from "./ui";

export function PricingEditor() {
  const catalog = useApi<{ plans: any[] }>("catalog");
  const settings = useApi("settings");
  const { busy, message, run } = useAction(async () => {
    await Promise.all([catalog.reload(), settings.reload()]);
  });
  const [form, setForm] = useState({ plan: "COMPANION", kind: "SUBSCRIPTION", amount: "5.99", interval: "MONTH", label: "", months: "1", pickable: false, replaces: "" });
  const [override, setOverride] = useState<string | null>(null);

  const createPrice = () =>
    run(
      () =>
        mApi("prices", {
          method: "POST",
          body: {
            plan: form.plan,
            kind: form.kind,
            amountCents: Math.round(parseFloat(form.amount) * 100),
            interval: form.interval,
            label: form.label || `$${form.amount}`,
            pickable: form.pickable,
            ...(form.kind === "GIFT" ? { months: Number(form.months) } : {}),
            ...(form.replaces ? { replacesLookupKey: form.replaces } : {}),
          },
        }),
      "New Stripe Price created."
    );

  return (
    <div className="space-y-6">
      <Notice message={message} />
      <Loading loading={catalog.loading} error={catalog.error} />
      {catalog.data?.plans.map((plan) => (
        <Card
          key={plan.id}
          title={`${plan.name} (${plan.code})`}
          actions={
            <Button tone="light" disabled={busy} onClick={() => void run(() => mApi(`plans/${plan.code}`, { method: "PUT", body: { active: !plan.active } }))}>
              {plan.active ? "Hide plan" : "Show plan"}
            </Button>
          }
        >
          <p className="mb-3 text-sm text-slate-600">{plan.description}</p>
          <Table
            head={["Lookup key", "Kind", "Amount", "Interval", "Flags", "Stripe price", ""]}
            rows={plan.prices.map((p: any) => [
              <span key="k" className="font-mono text-xs">{p.lookupKey}</span>,
              p.kind,
              money(p.amountCents),
              p.interval,
              [p.active ? "active" : "inactive", p.pickable && "picker", p.isDefault && "default", p.isLegacy && "legacy"].filter(Boolean).join(", "),
              <span key="s" className="font-mono text-xs">{p.stripePriceId ?? "— run stripe-sync"}</span>,
              p.isLegacy ? (
                <span key="l" className="text-xs text-slate-400">existing subscribers</span>
              ) : (
                <Button key="b" tone="light" disabled={busy} onClick={() => void run(() => mApi(`prices/${p.lookupKey}/active`, { method: "PUT", body: { active: !p.active } }))}>
                  {p.active ? "Deactivate" : "Activate"}
                </Button>
              ),
            ])}
          />
        </Card>
      ))}

      <Card title="Add a price">
        <p className="mb-3 text-xs text-slate-500">
          Creates a brand-new Stripe Price. Existing Prices are never edited, so current subscribers keep their price. To change an amount, create the new price and pick the one it replaces.
        </p>
        <div className="grid gap-3 md:grid-cols-4">
          <Field label="Plan">
            <select className={inputClass} value={form.plan} disabled={form.kind === "GIFT"} onChange={(e) => setForm({ ...form, plan: e.target.value })}>
              {["COMPANION", "GUIDE", "JOURNEY_PASS"].map((p) => <option key={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Kind">
            <select className={inputClass} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, interval: e.target.value === "SUBSCRIPTION" ? "MONTH" : "ONE_TIME", ...(e.target.value === "GIFT" ? { plan: "COMPANION" } : {}) })}>
              {["SUBSCRIPTION", "GIFT", "PASS"].map((p) => <option key={p}>{p}</option>)}
            </select>
          </Field>
          {form.kind === "GIFT" && (
            <Field label="Gift length (months)">
              <select className={inputClass} value={form.months} onChange={(e) => setForm({ ...form, months: e.target.value })}>
                {["1", "3", "6"].map((m) => <option key={m}>{m}</option>)}
              </select>
            </Field>
          )}
          <Field label="Amount (USD)">
            <input className={inputClass} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} inputMode="decimal" />
          </Field>
          <Field label="Interval">
            <select className={inputClass} value={form.interval} onChange={(e) => setForm({ ...form, interval: e.target.value })}>
              {["MONTH", "YEAR", "ONE_TIME"].map((p) => <option key={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Label">
            <input className={inputClass} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder="$6.99 / month" />
          </Field>
          <Field label="Replaces (lookup key, optional)">
            <input className={inputClass} value={form.replaces} onChange={(e) => setForm({ ...form, replaces: e.target.value })} />
          </Field>
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={form.pickable} onChange={(e) => setForm({ ...form, pickable: e.target.checked })} /> Show in choose-your-price picker
          </label>
          <div className="flex items-end">
            <Button disabled={busy} onClick={() => void createPrice()}>Create price</Button>
          </div>
        </div>
      </Card>

      <Card title="Rates, caps and thresholds (overrides)">
        <p className="mb-2 text-xs text-slate-500">
          JSON overrides on top of config/monetization.ts. Allowed sections: <code>payouts</code>, <code>credentialing</code>, and <code>pricing</code> (not plans/prices). Requires step-up MFA. All amounts are in cents.
        </p>
        <textarea
          className={`${inputClass} h-48 w-full font-mono text-xs`}
          value={override ?? JSON.stringify(settings.data?.overrides ?? {}, null, 2)}
          onChange={(e) => setOverride(e.target.value)}
        />
        <div className="mt-2 flex gap-2">
          <Button
            disabled={busy || override === null}
            onClick={() => {
              let parsed: unknown;
              try {
                parsed = JSON.parse(override ?? "{}");
              } catch {
                window.alert("That isn't valid JSON.");
                return;
              }
              void run(() => mApi("config", { method: "PUT", body: parsed }), "Overrides saved.").then(() => setOverride(null));
            }}
          >
            Save overrides
          </Button>
          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer">Effective config</summary>
            <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-slate-50 p-3">{JSON.stringify(settings.data?.config ?? {}, null, 2)}</pre>
          </details>
        </div>
      </Card>
    </div>
  );
}
