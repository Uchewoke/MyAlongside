"use client";

import { useState } from "react";
import { Button, Card, Field, Loading, Notice, Table, date, inputClass, mApi, money, useAction, useApi } from "./ui";

function lastMonth() {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function PayoutsAdmin() {
  const batches = useApi<{ batches: any[] }>("payouts/batches");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [period, setPeriod] = useState(lastMonth());
  const [adj, setAdj] = useState({ mentorId: "", amount: "", reason: "" });
  const [preview, setPreview] = useState<any[] | null>(null);

  const loadDetail = async (id: string) => {
    setSelected(id);
    setDetail(await mApi(`payouts/batches/${id}`));
  };
  const { busy, message, run } = useAction(async () => {
    await batches.reload();
    if (selected) await loadDetail(selected);
  });

  return (
    <div className="space-y-6">
      <Notice message={message} />
      <Card title="Create batch preview">
        <p className="mb-3 text-xs text-slate-500">
          Collects every AVAILABLE (past the 30-day hold), unbatched earning. Balances under the minimum, unready Stripe accounts and safety-paused mentors roll over. The job does this automatically on the payout day.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Period">
            <input className={inputClass} value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="2026-10" />
          </Field>
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const r = await mApi<{ batch: any; planned: any[] }>("payouts/batches", { method: "POST", body: { periodMonth: period } });
                setPreview(r.planned);
                await loadDetail(r.batch.id);
              }, "Draft batch created.")
            }
          >
            Build preview
          </Button>
        </div>
        {preview && (
          <div className="mt-4">
            <Table head={["Mentor", "Gross", "Donated", "Transfer", "Result"]} rows={preview.map((p) => [<span key="m" className="font-mono text-xs">{p.mentorId}</span>, money(p.grossCents), money(p.donatedCents), money(p.transferCents), p.status === "PAY" ? "Pay" : `Skip: ${p.reason}`])} />
          </div>
        )}
      </Card>

      <Card title="Batches">
        <Loading loading={batches.loading} error={batches.error} />
        <Table
          head={["Created", "Period", "Status", "Total", ""]}
          rows={(batches.data?.batches ?? []).map((b) => [date(b.createdAt), b.periodMonth, b.status, money(b.totalCents), <Button key="v" tone="light" onClick={() => void loadDetail(b.id)}>Open</Button>])}
        />
      </Card>

      {detail && (
        <Card
          title={`Batch ${detail.periodMonth} — ${detail.status}`}
          actions={
            <div className="flex flex-wrap gap-2">
              {detail.status === "DRAFT" && <Button disabled={busy} onClick={() => void run(() => mApi(`payouts/batches/${detail.id}/approve`, { method: "POST" }), "Approved.")}>Approve</Button>}
              {["APPROVED", "EXECUTING"].includes(detail.status) && (
                <Button
                  tone="danger"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm(`Send ${detail.payouts.length} Stripe transfers now?`)) void run(() => mApi(`payouts/batches/${detail.id}/execute`, { method: "POST" }), "Batch executed.");
                  }}
                >
                  Execute transfers
                </Button>
              )}
              {["DRAFT", "APPROVED"].includes(detail.status) && <Button tone="light" disabled={busy} onClick={() => void run(() => mApi(`payouts/batches/${detail.id}/cancel`, { method: "POST" }), "Canceled; earnings returned to available.")}>Cancel</Button>}
              <a className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700" href={`/api/monetization/payouts/batches/${detail.id}/csv`}>CSV</a>
            </div>
          }
        >
          <p className="mb-3 text-xs text-slate-500">Approval must come from a different admin than the one who created the batch. Approving and executing require a fresh MFA code.</p>
          <Table
            head={["Mentor", "Transfer", "Donated", "Status", "Stripe transfer", "Note"]}
            rows={detail.payouts.map((p: any) => [p.mentor ? `${p.mentor.name} (${p.mentor.email})` : p.mentorId, money(p.amountCents), money(p.donatedCents), p.status, <span key="t" className="font-mono text-xs">{p.stripeTransferId ?? "—"}</span>, p.failureReason ?? ""])}
          />
        </Card>
      )}

      <Card title="Manual adjustment">
        <p className="mb-3 text-xs text-slate-500">Positive or negative. A reason is required and recorded in the audit log. Available immediately for the next payout. Requires a fresh MFA code.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Mentor user id">
            <input className={inputClass} value={adj.mentorId} onChange={(e) => setAdj({ ...adj, mentorId: e.target.value })} />
          </Field>
          <Field label="Amount (USD, ±)">
            <input className={`${inputClass} w-28`} value={adj.amount} onChange={(e) => setAdj({ ...adj, amount: e.target.value })} />
          </Field>
          <Field label="Reason">
            <input className={`${inputClass} w-72`} value={adj.reason} onChange={(e) => setAdj({ ...adj, reason: e.target.value })} />
          </Field>
          <Button
            disabled={busy || !adj.mentorId || !adj.reason}
            onClick={() => void run(() => mApi("payouts/adjustments", { method: "POST", body: { mentorId: adj.mentorId, amountCents: Math.round(parseFloat(adj.amount) * 100), reason: adj.reason } }), "Adjustment recorded.")}
          >
            Record adjustment
          </Button>
        </div>
      </Card>
    </div>
  );
}
