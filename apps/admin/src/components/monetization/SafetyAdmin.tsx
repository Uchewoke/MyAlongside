"use client";

import { useState } from "react";
import { Button, Card, Loading, Notice, Table, date, mApi, useAction, useApi } from "./ui";

export function SafetyAdmin() {
  const incidents = useApi<{ incidents: any[] }>("incidents");
  const audits = useApi<{ audits: any[] }>("audits");
  const [reading, setReading] = useState<any>(null);
  const { busy, message, run } = useAction(async () => {
    await Promise.all([incidents.reload(), audits.reload()]);
  });

  return (
    <div className="space-y-6">
      <Notice message={message} />
      <Card title="Safety incidents">
        <p className="mb-3 text-xs text-slate-500">A new report pauses the mentor's matching and payouts at once. The pause lifts only when nothing is open and nothing was substantiated.</p>
        <Loading loading={incidents.loading} error={incidents.error} />
        <Table
          head={["Reported", "Mentor", "Category", "Description", "Status", ""]}
          empty="No incidents."
          rows={(incidents.data?.incidents ?? []).map((i) => [
            date(i.createdAt),
            <span key="m" className="font-mono text-xs">{i.mentorId}</span>,
            i.category,
            <span key="d" className="whitespace-pre-wrap">{i.description}</span>,
            i.status,
            <div key="a" className="flex flex-col gap-1">
              {i.status === "REPORTED" && <Button tone="light" disabled={busy} onClick={() => void run(() => mApi(`incidents/${i.id}`, { method: "POST", body: { status: "UNDER_REVIEW" } }), "Triage started.")}>Start review</Button>}
              {["REPORTED", "UNDER_REVIEW"].includes(i.status) && (
                <>
                  <Button tone="danger" disabled={busy} onClick={() => { const notes = window.prompt("Findings:"); if (notes) void run(() => mApi(`incidents/${i.id}`, { method: "POST", body: { status: "SUBSTANTIATED", notes } }), "Substantiated: mentor stays paused."); }}>Substantiated</Button>
                  <Button disabled={busy} onClick={() => { const notes = window.prompt("Findings:"); if (notes) void run(() => mApi(`incidents/${i.id}`, { method: "POST", body: { status: "UNSUBSTANTIATED", notes } }), "Unsubstantiated."); }}>Unsubstantiated</Button>
                </>
              )}
            </div>,
          ])}
        />
      </Card>

      <Card
        title="Conversation audits"
        actions={<Button tone="light" disabled={busy} onClick={() => void run(() => mApi("audits/sample", { method: "POST" }), "Sampled this month's audits.")}>Sample this month</Button>}
      >
        <p className="mb-3 text-xs text-slate-500">You only see metadata here. Opening a conversation flags it and logs your reason each time; senders appear as mentor/mentee only.</p>
        <Loading loading={audits.loading} error={audits.error} />
        <Table
          head={["Selected", "Why", "Mentor", "Flagged", ""]}
          empty="No open audits."
          rows={(audits.data?.audits ?? []).map((a) => [
            date(a.createdAt),
            a.selectionReason,
            <span key="m" className="font-mono text-xs">{a.mentorId}</span>,
            a.flagged ? `yes: ${a.flagReason}` : "no",
            <Button
              key="o"
              tone="light"
              disabled={busy}
              onClick={() => {
                const reason = window.prompt("Why do you need to read this conversation? (logged)");
                if (reason) void run(async () => setReading(await mApi(`audits/${a.id}/read`, { method: "POST", body: { reason } })), "Opened (logged).");
              }}
            >
              Read
            </Button>,
          ])}
        />
      </Card>

      {reading && (
        <Card
          title="Audited conversation"
          actions={
            <div className="flex gap-2">
              {(["pass", "concern", "fail"] as const).map((o) => (
                <Button key={o} tone={o === "fail" ? "danger" : o === "pass" ? "dark" : "light"} disabled={busy} onClick={() => { const notes = window.prompt(`Notes for "${o}":`) ?? ""; void run(() => mApi(`audits/${reading.audit.id}/outcome`, { method: "POST", body: { outcome: o, notes } }), "Outcome recorded.").then(() => setReading(null)); }}>
                  {o}
                </Button>
              ))}
            </div>
          }
        >
          <div className="max-h-[32rem] space-y-2 overflow-y-auto">
            {reading.messages.map((m: any) => (
              <div key={m.id} className={`rounded-xl p-3 text-sm ${m.from === "mentor" ? "bg-emerald-50" : "bg-slate-50"}`}>
                <p className="text-xs font-semibold uppercase text-slate-500">{m.from} · {new Date(m.createdAt).toLocaleString()}</p>
                <p className="mt-1 whitespace-pre-wrap text-slate-800">{m.content}</p>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
