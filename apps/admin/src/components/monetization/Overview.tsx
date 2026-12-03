"use client";

import { Button, Card, Loading, Notice, Stat, Table, mApi, money, useAction, useApi } from "./ui";

const FLAG_HELP: Record<string, string> = {
  pricing_v2: "New plans, entitlement paywall, gifts, sponsor codes, scholarships, live sessions.",
  credentialing_v2: "Mentor ladder, level-based matching and caps, badges.",
  mentor_payouts: "Earnings, Connect onboarding, payout batches. Needs the other two flags on.",
};

export function MonetizationOverview() {
  const metrics = useApi("metrics");
  const settings = useApi("settings");
  const { busy, message, run } = useAction(async () => {
    await Promise.all([settings.reload(), metrics.reload()]);
  });
  const m = metrics.data;

  return (
    <div className="space-y-6">
      <Card title="Feature flags">
        <Loading loading={settings.loading} error={settings.error} />
        <Notice message={message} />
        <div className="mt-2 space-y-3">
          {settings.data &&
            Object.entries(settings.data.flags as Record<string, boolean>).map(([flag, enabled]) => (
              <div key={flag} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
                <div>
                  <p className="font-mono text-sm font-semibold text-slate-900">{flag}</p>
                  <p className="text-xs text-slate-500">{FLAG_HELP[flag]}</p>
                </div>
                <div className="flex items-center gap-3">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${enabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>{enabled ? "ON" : "OFF"}</span>
                  <Button
                    tone={enabled ? "danger" : "dark"}
                    disabled={busy}
                    onClick={() => {
                      if (!window.confirm(`${enabled ? "Turn OFF" : "Turn ON"} ${flag}? This changes what every user sees within 30 seconds.`)) return;
                      void run(() => mApi(`flags/${flag}`, { method: "PUT", body: { enabled: !enabled } }), `${flag} is now ${enabled ? "off" : "on"}.`);
                    }}
                  >
                    {enabled ? "Turn off" : "Turn on"}
                  </Button>
                </div>
              </div>
            ))}
        </div>
      </Card>

      <Loading loading={metrics.loading} error={metrics.error} />
      {m && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="MRR" value={money(m.mrrCents)} hint="Stripe subscriptions, yearly ÷ 12" />
            <Stat label="Trial → paid" value={m.trialToPaid.rate === null ? "—" : `${Math.round(m.trialToPaid.rate * 100)}%`} hint={`${m.trialToPaid.converted}/${m.trialToPaid.cohortSize} whose trial ended in the last 30 days`} />
            <Stat label="Months gifted this month" value={m.scholarships.monthsGiftedThisMonth} hint={`${m.scholarships.monthsGiftedAllTime} all-time · pool ${money(m.scholarships.poolBalanceCents)}`} />
            <Stat
              label="Payout ÷ net revenue"
              value={m.payoutShare.percent === null ? "—" : `${m.payoutShare.percent}%`}
              hint={`${m.payoutShare.periodMonth} · target ≤ ${m.payoutShare.targetPercent}%`}
            />
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <Card title="MRR by plan">
              <Table head={["Plan", "MRR"]} rows={Object.entries(m.mrrByPlanCents as Record<string, number>).map(([k, v]) => [k, money(v)])} />
            </Card>
            <Card title="Choose-your-price mix (Companion monthly)">
              <Table head={["Price", "Active"]} rows={Object.entries(m.chooseYourPriceMix as Record<string, number>).map(([k, v]) => [k, v])} />
            </Card>
            <Card title="Active seats by plan and source">
              <Table
                head={["Plan", "Source", "Active"]}
                rows={Object.entries(m.activeByPlanAndSource as Record<string, Record<string, number>>).flatMap(([plan, bySource]) => Object.entries(bySource).map(([src, n]) => [plan, src, n]))}
              />
            </Card>
            <Card title="Mentors">
              <Table head={["Level", "Mentors"]} rows={Object.entries(m.mentorsByLevel as Record<string, number>).map(([k, v]) => [k, v])} />
              <p className="mt-3 text-xs text-slate-500">Average active mentees per mentor: {m.avgActiveMenteesPerMentor}</p>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
