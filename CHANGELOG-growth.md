# Growth systems changelog

One entry per phase of `MYALONGSIDE_GROWTH_SYSTEMS.md`.

## Phase 1: Landing page + funnel (`growth/phase-1-guide`)

**Files**
- `apps/web/src/app/guide/**`: opt-in page, thank-you page, form, header/footer, CSS module, self-hosted fonts (ported from `_handoff/myalongside-frontend`)
- `apps/web/src/app/api/leads/route.ts`: saves the form to `leads`
- `apps/web/src/lib/db.ts`, `apps/web/src/lib/leads.ts`: `pg` pool and lead validation
- `apps/web/public/downloads/the-first-30-days-myalongside.pdf`
- `apps/web/package.json`, `package-lock.json`: added `pg`, dev `@types/pg`

**Changes from the handoff code**
- Footer links point to `/legal/privacy` and `/legal/terms` (the site's real legal routes).
- Thank-you copy says "Usually matched within minutes", matching the confirmed product facts.

**Env (Vercel, apps/web project):** `DATABASE_URL` (Neon pooled address), `NEXT_PUBLIC_GA_ID` (optional).

**SQL:** none (`leads` and `lead_events` already exist).

**How to test**
1. `/guide?utm_source=test` → submit → lands on `/guide/thank-you`, the PDF downloads, and the Neon `leads` row has `utm_source = test`.
2. Submit the same email from `/guide?utm_source=tiktok` → the row still says `test`.
3. A bad email shows an inline error and saves nothing.
4. GA4 Realtime shows one `generate_lead` per submission, none on refresh.

## Phase 2: CRM (`growth/phase-2-crm`)

**Files**
- `apps/web/src/app/crm/**`: login, leads list, lead page, pipeline, reports, CSV export, CSS module (ported from `_handoff/myalongside-frontend`)
- `apps/web/src/lib/crm/**`: password session, queries, server actions, statuses, `markLeadStatus` helper
- `apps/web/src/app/robots.ts` (new): disallows `/crm`

**Changes from the handoff code**
- `crm/(app)/layout.tsx` checks the session before rendering instead of inside `<Suspense>`. On Next 15 the Suspense version answered signed-out visitors with a 200 and a meta refresh; now they get a real 307 to `/crm/login`. Every page, action and the export route still check the session themselves.

**Env (Vercel, apps/web project):** `CRM_PASSWORD` (12+ characters), `CRM_SESSION_SECRET` (32+ random characters; changing it signs everyone out).

**SQL:** none.

**How to test**
1. Signed out: `/crm`, `/crm/pipeline`, `/crm/reports` and `/crm/<id>` redirect (307) to `/crm/login`; `/crm/export` returns 401.
2. Sign in with `CRM_PASSWORD`: leads list, search, filters and CSV match Neon.
3. On a lead page: change the status and add a note; both appear under History and in `lead_events`.
4. Pipeline moves and Reports totals match `select status, utm_source, count(*) from leads group by 1, 2;`.
5. A CSV cell starting with `= + - @` is prefixed with `'`.
6. `/robots.txt` shows `Disallow: /crm`.

## Phase 3: Lead follow-up emails (`growth/phase-3-followups`)

**Files**
- `db/sql/003_email_sends.sql` (new): the `email_sends` table
- `apps/web/src/lib/email/config.ts`: settings, daily cap, preview allowlist, setup check
- `apps/web/src/lib/email/send.ts`: Resend wrapper with `List-Unsubscribe` + one-click headers and an idempotency key
- `apps/web/src/lib/email/templates/guide-followup.ts`: day 0, 1, 3, 7 emails (text + HTML)
- `apps/web/src/lib/email/unsubscribe.ts`: HMAC unsubscribe tokens, unsubscribe + CRM history
- `apps/web/src/lib/email/followups.ts`: who is due what; claim-then-send so each step goes out at most once
- `apps/web/src/app/api/cron/followups/route.ts`: hourly cron, `CRON_SECRET` required
- `apps/web/src/app/api/email/unsubscribe/route.ts`: GET confirm page, POST unsubscribe and RFC 8058 one-click
- `apps/web/src/app/api/leads/route.ts`: sends day 0 after the response (`after()`)
- `apps/web/src/app/crm/(app)/[id]/page.tsx`, `apps/web/src/lib/crm/queries.ts`: "Emails sent" panel
- `apps/web/vercel.json` (new): hourly cron
- `apps/web/package.json`, `package-lock.json`: added `resend` (^6.42.0)

**Decisions beyond the playbook**
- `email_sends.status` also allows `sending`: the row is claimed before calling Resend, so the instant day-0 send and the cron can never both send a step.
- At most one email per lead per 20 hours, so leads who signed up before launch don't get several emails in a row.
- `EMAIL_DAILY_CAP` counts sends in the last 24 hours, not per run, so hourly runs stay under Resend's 100/day.
- Failed sends are recorded with the reason and not retried automatically.
- Outside production (`VERCEL_ENV` ≠ `production`), emails go only to `EMAIL_TEST_ALLOWLIST`; `FOLLOWUP_TEST_DAYS_OFFSET` works only there.
- If any required setting is missing, nothing is sent or recorded, so no lead loses an email to a setup gap.

**Env (Vercel, apps/web project):** `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `UNSUBSCRIBE_SECRET` (32+), `CRON_SECRET` (32+), `COMPANY_POSTAL_ADDRESS`; optional `EMAIL_DAILY_CAP` (default 90), `SITE_URL` (default `https://www.myalongside.com`); preview only: `EMAIL_TEST_ALLOWLIST`, `FOLLOWUP_TEST_DAYS_OFFSET`.

**SQL:** run `db/sql/003_email_sends.sql` in Neon before deploying.

**Still to do:** mirror `email_sends` as `EmailSend` in `backend/prisma/schema.prisma` once the `Lead` model (PR #4) is merged.

**How to test**
1. Sign up on `/guide` with your own email: day 0 arrives within a minute; the CRM lead page shows it under "Emails sent" and the status is Nurturing.
2. Preview with `FOLLOWUP_TEST_DAYS_OFFSET` = 1, 3, 7 (redeploy each time) and call the cron with `CRON_SECRET`: days 1, 3 and 7 arrive once each.
3. The unsubscribe link and Gmail's unsubscribe button both set the status to Unsubscribed; nothing more is sent.
4. A lead set to Trial started gets nothing more.
5. Every email shows the unsubscribe link, the 988 line and the postal address.
6. `/api/cron/followups` without the secret returns 401.
