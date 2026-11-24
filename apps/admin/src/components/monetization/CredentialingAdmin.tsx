"use client";

import { useState } from "react";
import { Button, Card, Loading, Notice, Table, date, inputClass, mApi, useAction, useApi } from "./ui";

const CHECKLIST = [
  ["documentMatchesName", "Document name matches the mentor's verified identity"],
  ["issuerVerified", "Issuing body confirmed (registry lookup or issuer contact)"],
  ["numberVerified", "Credential number confirmed in the issuer's registry"],
  ["notExpired", "Expiration date matches the registry and is in the future"],
  ["roleIsPeer", "Mentor understands they act in a peer (not clinical) role here"],
] as const;

export function CredentialingAdmin() {
  const queue = useApi("credentialing/queue");
  const expirations = useApi("credentialing/expirations");
  const [mentorId, setMentorId] = useState<string | null>(null);
  const [mentor, setMentor] = useState<any>(null);
  const [checks, setChecks] = useState<Record<string, Record<string, boolean>>>({});

  const openMentor = async (id: string) => {
    setMentorId(id);
    setMentor(await mApi(`credentialing/mentors/${id}`));
  };
  const { busy, message, run } = useAction(async () => {
    await Promise.all([queue.reload(), expirations.reload()]);
    if (mentorId) await openMentor(mentorId);
  });
  const q = queue.data;
  const who = (id: string) => (q?.users?.[id] ? `${q.users[id].name} <${q.users[id].email}>` : id);

  return (
    <div className="space-y-6">
      <Notice message={message} />
      <Loading loading={queue.loading} error={queue.error} />
      {q && (
        <>
          <Card title="Ready for a level grant">
            <Table
              head={["Mentor", "Current", "Qualifies for", ""]}
              empty="Nobody is waiting for a grant."
              rows={q.readyToGrant.map((r: any) => [
                who(r.userId),
                r.level,
                r.qualifiesFor,
                <div key="a" className="flex gap-2">
                  <Button tone="light" onClick={() => void openMentor(r.userId)}>Review</Button>
                  <Button disabled={busy} onClick={() => void run(() => mApi("credentialing/grant", { method: "POST", body: { userId: r.userId, level: r.level + 1 } }), `Granted level ${r.level + 1}.`)}>Grant level {r.level + 1}</Button>
                </div>,
              ])}
            />
          </Card>

          <Card title="Steps waiting for a reviewer">
            <Table
              head={["Mentor", "Step", "Notes", "Since", ""]}
              empty="No steps waiting."
              rows={q.pendingSteps.map((s: any) => [
                who(s.userId),
                s.key,
                s.notes ?? "",
                date(s.updatedAt),
                <div key="a" className="flex flex-wrap gap-2">
                  <Button tone="light" onClick={() => void openMentor(s.userId)}>Open</Button>
                  <Button disabled={busy} onClick={() => void run(() => mApi("credentialing/steps", { method: "POST", body: { userId: s.userId, key: s.key, status: "PASSED" } }), "Marked passed.")}>Pass</Button>
                  <Button tone="danger" disabled={busy} onClick={() => { const notes = window.prompt("Reason (shared with the mentor's record):"); if (notes) void run(() => mApi("credentialing/steps", { method: "POST", body: { userId: s.userId, key: s.key, status: "FAILED", notes } }), "Marked failed."); }}>Fail</Button>
                </div>,
              ])}
            />
          </Card>

          <Card title="Background checks needing review (FCRA)">
            <p className="mb-3 text-xs text-slate-500">
              CONSIDER results never auto-fail. Do an individualized review: clear it, or send the pre-adverse notice, wait out the period, then send the final notice. Report contents stay with the vendor; only the report id is stored here.
            </p>
            <Table
              head={["Mentor", "Status", "Vendor report", "Pre-adverse sent", ""]}
              empty="Nothing to review."
              rows={q.backgroundChecks.map((c: any) => [
                who(c.userId),
                c.status,
                <span key="r" className="font-mono text-xs">{c.provider}:{c.vendorReportId ?? "—"}</span>,
                date(c.preAdverseSentAt),
                <div key="a" className="flex flex-wrap gap-2">
                  <Button tone="light" disabled={busy} onClick={() => { const note = window.prompt("Why is this OK to clear? (individualized assessment)"); if (note) void run(() => mApi(`credentialing/background-checks/${c.id}/clear`, { method: "POST", body: { note } }), "Cleared."); }}>Clear</Button>
                  {c.status === "CONSIDER" && <Button disabled={busy} onClick={() => void run(() => mApi(`credentialing/background-checks/${c.id}/pre-adverse`, { method: "POST" }), "Pre-adverse notice sent.")}>Send pre-adverse</Button>}
                  {c.status === "PRE_ADVERSE_SENT" && <Button tone="danger" disabled={busy} onClick={() => void run(() => mApi(`credentialing/background-checks/${c.id}/final-adverse`, { method: "POST" }), "Final notice sent.")}>Send final adverse</Button>}
                </div>,
              ])}
            />
          </Card>

          <Card title="External credentials to verify">
            <Table
              head={["Mentor", "Type", "Issuer", "State", "Expires", "Checklist", ""]}
              empty="No credentials waiting."
              rows={q.pendingCredentials.map((c: any) => [
                who(c.userId),
                c.credentialType,
                c.issuingBody,
                c.state ?? "",
                date(c.expiresAt),
                <div key="c" className="space-y-1">
                  {CHECKLIST.map(([key, label]) => (
                    <label key={key} className="flex items-start gap-1 text-xs">
                      <input type="checkbox" checked={Boolean(checks[c.id]?.[key])} onChange={(e) => setChecks({ ...checks, [c.id]: { ...checks[c.id], [key]: e.target.checked } })} />
                      {label}
                    </label>
                  ))}
                </div>,
                <div key="a" className="flex flex-col gap-2">
                  <Button tone="light" disabled={busy} onClick={() => void run(async () => { const r = await mApi<{ credentialNumber: string }>(`credentialing/credentials/${c.id}`); window.alert(`Credential number: ${r.credentialNumber}\n(This view was logged.)`); }, "Number viewed (logged).")}>Show number</Button>
                  {c.hasDocument && <Button tone="light" disabled={busy} onClick={() => { const reason = window.prompt("Reason for opening this document:"); if (reason) void run(async () => { const r = await mApi<{ url: string }>(`credentialing/credentials/${c.id}/document-url`, { method: "POST", body: { reason } }); window.open(r.url, "_blank", "noopener"); }, "Document link opened (expires in 5 minutes)."); }}>Open document</Button>}
                  <Button disabled={busy} onClick={() => void run(() => mApi(`credentialing/credentials/${c.id}/review`, { method: "POST", body: { verified: true, checklist: checks[c.id] ?? {} } }), "Verified.")}>Verify</Button>
                  <Button tone="danger" disabled={busy} onClick={() => { const reason = window.prompt("Why is it rejected?"); if (reason) void run(() => mApi(`credentialing/credentials/${c.id}/review`, { method: "POST", body: { verified: false, checklist: checks[c.id] ?? {}, reason } }), "Rejected."); }}>Reject</Button>
                </div>,
              ])}
            />
          </Card>
        </>
      )}

      <Card title="Expirations">
        <Loading loading={expirations.loading} error={expirations.error} />
        {expirations.data && (
          <div className="grid gap-4 md:grid-cols-2">
            <Table head={["Mentor", "Credential", "Expires", "Reminders sent"]} empty="Nothing expiring in 60 days." rows={expirations.data.expiring.map((c: any) => [c.userId, c.credentialType, date(c.expiresAt), (c.remindersSent ?? []).join(", ")])} />
            <Table head={["Mentor", "Recertification due"]} empty="No recertifications due in 30 days." rows={expirations.data.recertDue.map((p: any) => [p.userId, date(p.recertDueAt)])} />
          </div>
        )}
      </Card>

      <Card title="Look up a mentor">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const v = new FormData(e.currentTarget).get("id");
            if (typeof v === "string" && v) void openMentor(v.trim());
          }}
        >
          <input name="id" className={`${inputClass} w-80`} placeholder="Mentor user id" />
          <button className="rounded-xl bg-slate-950 px-3 py-1.5 text-xs font-semibold text-white">Open</button>
        </form>
        {mentor && (
          <div className="mt-4 space-y-3 text-sm">
            <p className="font-semibold text-slate-900">
              {mentor.user?.name} · {mentor.user?.email} · role {mentor.user?.role} · level {mentor.ladder.level} ({mentor.ladder.levelName})
              {mentor.ladder.matchingPaused ? " · matching paused" : ""}
            </p>
            {mentor.profile?.applicationStatement && (
              <details>
                <summary className="cursor-pointer text-slate-600">Lived-experience statement</summary>
                <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3">{mentor.profile.applicationStatement}</p>
              </details>
            )}
            <Table head={["Level", "Requirement", "Status", "Detail"]} rows={mentor.ladder.steps.map((s: any) => [s.level, s.label, s.status, s.detail ?? ""])} />
            <Table head={["Agreement", "Version", "Signed as", "When", "IP"]} rows={mentor.signatures.map((s: any) => [s.agreementKey, s.agreementVersion, s.signedName, date(s.signedAt), s.ipAddress ?? ""])} />
          </div>
        )}
      </Card>
    </div>
  );
}
