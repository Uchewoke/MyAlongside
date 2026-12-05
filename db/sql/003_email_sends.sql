-- Phase 3: one row per follow-up email step per lead.
-- Run once in Neon Console → SQL Editor (production branch, neondb). Safe to re-run.
--
-- status:
--   sending  claimed by a sender, Resend call in progress
--   sent     Resend accepted it (provider_id = Resend message id)
--   failed   Resend refused it or the call errored (see error); not retried automatically
--   skipped  reserved for steps deliberately not sent
-- The unique key guarantees each step is sent at most once, even if the
-- hourly cron and the instant day-0 send race each other.

create table if not exists public.email_sends (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  lead_id     uuid not null references public.leads(id) on delete cascade,
  sequence    text not null,              -- 'guide_followup'
  step        int  not null,              -- 0, 1, 3, 7 (day number)
  provider_id text,                       -- Resend message id
  status      text not null default 'sent' check (status in ('sending','sent','failed','skipped')),
  error       text,
  unique (lead_id, sequence, step)
);
create index if not exists email_sends_lead_idx on public.email_sends (lead_id);
create index if not exists email_sends_created_at_idx on public.email_sends (created_at desc);

-- Check: should return 0
select count(*) from public.email_sends;
