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
