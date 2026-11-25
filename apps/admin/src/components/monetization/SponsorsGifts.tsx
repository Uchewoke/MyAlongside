"use client";

import { useState } from "react";
import { Button, Card, Field, Loading, Notice, Table, date, inputClass, mApi, money, useAction, useApi } from "./ui";

export function SponsorsGifts() {
  const sponsors = useApi<{ sponsors: any[] }>("sponsors");
  const gifts = useApi<{ gifts: any[] }>("gifts");
  const scholarships = useApi("scholarships");
  const { busy, message, run } = useAction(async () => {
    await Promise.all([sponsors.reload(), gifts.reload(), scholarships.reload()]);
  });
  const [newSponsor, setNewSponsor] = useState({ name: "", kind: "attorney", contactEmail: "" });
  const [newCode, setNewCode] = useState({ sponsorId: "", code: "", planCode: "COMPANION", monthsGranted: "3", seatCount: "25", expiresAt: "" });
  const [token, setToken] = useState<string | null>(null);
  const [poolAdj, setPoolAdj] = useState({ amount: "", note: "" });

  return (
    <div className="space-y-6">
      <Notice message={message} />
      {token && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">Sponsor report link (shown once, copy it now):</p>
          <code className="break-all text-xs">{`${window.location.origin.replace("admin.", "")}/sponsor-report?token=${token}`}</code>
          <p className="mt-1 text-xs">It shows redemption counts only, never who redeemed.</p>
        </div>
      )}

      <Card title="Scholarship queue (Pay It Forward)">
        <Loading loading={scholarships.loading} error={scholarships.error} />
        {scholarships.data && (
          <>
            <p className="mb-3 text-sm text-slate-600">Pool balance: <strong>{money(scholarships.data.balanceCents)}</strong></p>
            <Table
              head={["Requested", "Reason (self-attested)", ""]}
              empty="No pending requests."
              rows={scholarships.data.pending.map((r: any) => [
                date(r.createdAt),
                <span key="r" className="whitespace-pre-wrap">{r.reason}</span>,
                <div key="a" className="flex gap-2">
                  <Button disabled={busy} onClick={() =>
                    void run(
                      () => mApi<{ status: string; reason?: string }>(`scholarships/${r.id}/approve`, { method: "POST" }),
                      // A request closed because the person is already covered is a
                      // normal outcome: say why, and reload so it leaves the queue.
                      (res) => (res.status === "APPROVED" ? "Approved — a month was granted." : res.reason ?? "Request closed.")
                    )
                  }>Approve</Button>
                  <Button tone="light" disabled={busy} onClick={() => void run(() => mApi(`scholarships/${r.id}/deny`, { method: "POST" }), "Denied.")}>Deny</Button>
                </div>,
              ])}
            />
            <div className="mt-4 flex flex-wrap items-end gap-2">
              <Field label="Pool adjustment (USD, ±)">
                <input className={inputClass} value={poolAdj.amount} onChange={(e) => setPoolAdj({ ...poolAdj, amount: e.target.value })} />
              </Field>
              <Field label="Note">
                <input className={inputClass} value={poolAdj.note} onChange={(e) => setPoolAdj({ ...poolAdj, note: e.target.value })} />
              </Field>
              <Button disabled={busy} onClick={() => void run(() => mApi("pool/adjust", { method: "POST", body: { amountCents: Math.round(parseFloat(poolAdj.amount) * 100), note: poolAdj.note } }), "Pool adjusted.")}>Adjust</Button>
            </div>
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-slate-600">Recent ledger entries</summary>
              <Table head={["When", "Type", "Amount", "Months", "Note"]} rows={scholarships.data.ledger.map((e: any) => [date(e.createdAt), e.type, money(e.amountCents), e.months || "", e.note ?? ""])} />
            </details>
          </>
        )}
      </Card>

      <Card title="Sponsors (B2B2C)">
        <Loading loading={sponsors.loading} error={sponsors.error} />
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <Field label="Organization">
            <input className={inputClass} value={newSponsor.name} onChange={(e) => setNewSponsor({ ...newSponsor, name: e.target.value })} />
          </Field>
          <Field label="Kind">
            <select className={inputClass} value={newSponsor.kind} onChange={(e) => setNewSponsor({ ...newSponsor, kind: e.target.value })}>
              {["attorney", "mediator", "church", "employer", "eap", "hr", "other"].map((k) => <option key={k}>{k}</option>)}
            </select>
          </Field>
          <Field label="Contact email">
            <input className={inputClass} value={newSponsor.contactEmail} onChange={(e) => setNewSponsor({ ...newSponsor, contactEmail: e.target.value })} />
          </Field>
          <Button
            disabled={busy || !newSponsor.name}
            onClick={() =>
              void run(async () => {
                const r = await mApi<{ reportToken: string }>("sponsors", { method: "POST", body: { ...newSponsor, contactEmail: newSponsor.contactEmail || undefined } });
                setToken(r.reportToken);
              }, "Sponsor created.")
            }
          >
            Add sponsor
          </Button>
        </div>
        {sponsors.data?.sponsors.map((s) => (
          <div key={s.id} className="mb-4 rounded-xl border border-slate-200 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-slate-900">{s.name} <span className="text-xs font-normal text-slate-500">({s.kind})</span></p>
              <Button tone="light" disabled={busy} onClick={() => void run(async () => setToken((await mApi<{ reportToken: string }>(`sponsors/${s.id}/report-token`, { method: "POST" })).reportToken), "New report link created.")}>
                New report link
              </Button>
            </div>
            <Table
              head={["Code", "Plan", "Months", "Seats used", "Expires", ""]}
              empty="No codes yet."
              rows={s.codes.map((c: any) => [
                <span key="c" className="font-mono text-xs">{c.code}</span>,
                c.planCode,
                c.monthsGranted,
                `${c.seatsUsed} / ${c.seatCount}`,
                date(c.expiresAt),
                <Button key="t" tone="light" disabled={busy} onClick={() => void run(() => mApi(`sponsor-codes/${c.id}`, { method: "PUT", body: { active: !c.active } }))}>{c.active ? "Disable" : "Enable"}</Button>,
              ])}
            />
          </div>
        ))}
        <div className="flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
          <Field label="Sponsor">
            <select className={inputClass} value={newCode.sponsorId} onChange={(e) => setNewCode({ ...newCode, sponsorId: e.target.value })}>
              <option value="">Choose…</option>
              {sponsors.data?.sponsors.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="Code (blank = generate)">
            <input className={inputClass} value={newCode.code} onChange={(e) => setNewCode({ ...newCode, code: e.target.value })} />
          </Field>
          <Field label="Plan">
            <select className={inputClass} value={newCode.planCode} onChange={(e) => setNewCode({ ...newCode, planCode: e.target.value })}>
              <option>COMPANION</option>
              <option>GUIDE</option>
            </select>
          </Field>
          <Field label="Months">
            <input className={`${inputClass} w-20`} value={newCode.monthsGranted} onChange={(e) => setNewCode({ ...newCode, monthsGranted: e.target.value })} />
          </Field>
          <Field label="Seats">
            <input className={`${inputClass} w-24`} value={newCode.seatCount} onChange={(e) => setNewCode({ ...newCode, seatCount: e.target.value })} />
          </Field>
          <Field label="Expires">
            <input type="date" className={inputClass} value={newCode.expiresAt} onChange={(e) => setNewCode({ ...newCode, expiresAt: e.target.value })} />
          </Field>
          <Button
            disabled={busy || !newCode.sponsorId || !newCode.expiresAt}
            onClick={() =>
              void run(
                () =>
                  mApi(`sponsors/${newCode.sponsorId}/codes`, {
                    method: "POST",
                    body: { code: newCode.code || undefined, planCode: newCode.planCode, monthsGranted: Number(newCode.monthsGranted), seatCount: Number(newCode.seatCount), expiresAt: new Date(`${newCode.expiresAt}T23:59:59Z`).toISOString() },
                  }),
                "Code created."
              )
            }
          >
            Create code
          </Button>
        </div>
      </Card>

      <Card title="Gift codes">
        <Loading loading={gifts.loading} error={gifts.error} />
        <Table
          head={["Bought", "Code", "Months", "Paid", "Status", "Expires"]}
          rows={(gifts.data?.gifts ?? []).map((g) => [date(g.createdAt), g.codeHint ? `…${g.codeHint}` : "—", g.months, money(g.amountCents), g.status, date(g.expiresAt)])}
        />
      </Card>
    </div>
  );
}
