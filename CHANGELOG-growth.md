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
