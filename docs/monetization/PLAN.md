# Pricing, Mentor Payouts & Credentialing — Implementation Plan

Source brief: `myalongside-pricing-payouts-credentialing-prompt.md`.
Everything ships behind three flags (`pricing_v2`, `mentor_payouts`, `credentialing_v2`), all **off** by default.

## Conflicts with the brief (read first)

| # | The brief assumes | What the repo actually has | What I did |
|---|---|---|---|
| 1 | "Postgres RLS" already in place | No RLS anywhere. Authorization is app-level (`createSecureRouter` + `Permission.*` + ABAC helpers). Prisma connects as one DB role. | New tables get `ENABLE` + `FORCE ROW LEVEL SECURITY` with policies keyed on `app.user_id` / `app.role` session settings. Code reaches them through `withRls(ctx, fn)` (`backend/src/lib/rls.ts`), which sets those settings with `set_config(..., true)` inside a transaction (safe with Neon's PgBouncer transaction pooling). **A plain `prisma.earningEvent.findMany()` outside `withRls` returns zero rows**, so it fails closed. Existing tables are untouched. **Launch blocker:** the app's DB role must not have `BYPASSRLS` (see checklist). |
| 2 | Existing $5.99 subscribers stored in the DB | The Stripe webhook only saves `stripeCustomerId`; `User.subscriptionTier` is never updated. The current product is "Live Event Access" (`STRIPE_PRICE_LIVE_EVENT`, $5.99 with a 30-day Stripe trial). | The legacy price is seeded as a `PriceOption` (`companion_legacy_monthly_599`, `isLegacy`) on the **Companion** plan, pointing at the *existing* Stripe Price ID. `scripts/backfill-legacy-subscribers.ts` reads live Stripe subscriptions on that price and creates `Subscription` rows. Stripe billing is not touched. |
| 3 | Paywall gates chat | Nothing gates chat today (`hasTierFeature` exists but tier is always FREE). | With `pricing_v2` on, entitlements gate messaging, live booking and matching. Off = unchanged. Trial is computed from `max(user.createdAt, pricing.trialAnchorDate)` so existing free users get a fresh 30 days at launch instead of losing access instantly. |
| 4 | Mentors are matched to mentees | Seekers pick mentors themselves (`POST /api/matches` with a `mentorId`); there is no auto-matcher. Mentors are `User(role=MENTOR)` + `MentorProfile`; applications are `MentorLead` rows. | "Matching by level" = mentor lists/search are filtered and `createMatch` is rejected when the mentor's level or caps don't fit the seeker's plan. `MentorLead` stays the intake; a converted lead becomes a Level 0 Applicant. |
| 5 | Existing mentors have a level | No levels exist. | Existing mentors start at **Level 0** (configurable via `credentialing.grandfatherLevel`). Showing "Verified Peer" without ID or background checks would mislead mentees, so I didn't grandfather them up. **Your decision**: with `credentialing_v2` on, unverified mentors disappear from matching until they complete Level 1. |
| 6 | Background-job setup | None. The API runs as one Node process under systemd on a VM. | Jobs are idempotent CLI scripts (`backend/scripts/jobs/*.ts`) plus systemd timer units in `backend/deploy/systemd/`. No in-process cron, so a second API instance never double-runs jobs. |
| 7 | Private object storage | None. | `DocumentStorage` adapter. Dev and single-VM implementation: files outside the web root (`CREDENTIAL_STORAGE_DIR`), served only through HMAC-signed URLs that expire after 5 minutes (`/api/files/...`). Swap in S3/R2 by implementing the same interface. |
| 8 | Video calls and SMS | Neither exists. | Live sessions store a `meetingUrl` the mentor provides. Gift codes are delivered by email only. SMS and video are follow-ups. |
| 9 | Ratings model | `MentorProfile.rating` is a bare float. | New `MentorRating` table (prompts at weeks 2/6/12). The rolling rating is computed from it. `MentorProfile.rating` is kept in sync for existing UI. |
| 10 | Mentor caps | `MentorProfile.maxSeekers` (default 5). | Caps from config (15 Companion / 8 Guide) apply when `credentialing_v2` is on. `maxSeekers` still applies when it's off. |

## Order of work (one commit each)
1. Config, flags and schema: `config/monetization.ts`, `PlatformSetting`, all models, one migration with RLS policies.
2. Pricing and entitlements: Stripe sync seed, checkout (price picker, gifts, donations, Journey Pass), redemption (gift and sponsor), scholarships, pause/cancel, the graduate credit, entitlement-based gating, matching by level, live-session booking, idempotent webhooks.
3. Credentialing: ladder service, adapters (identity, background check with FCRA flow, e-sign), LMS, external credentials with expiry reminders and downgrade, ratings, incidents, conversation audits.
4. Payouts: pure earnings-rules engine, nightly job, payout batching, Connect Express onboarding, clawbacks.
5. Admin: backend admin APIs plus admin console pages (plans/prices, sponsors/gifts/scholarships, credentialing queue, incidents, payouts, metrics).
6. Copy and tests: pricing/earn pages, disclaimers, tests, `LAUNCH.md`.

## Money rules (single source of truth: `backend/src/config/monetization.ts`)
- Every amount is an integer number of cents. Earnings are computed server-side only.
- Week buckets for "active mentee": calendar-month days 1–7, 8–14, 15–21, 22–28, 29–end (UTC). Deterministic and testable.
- A mentor switch mid-month is pro-rated by week buckets held. A plan change mid-month pays the plan held for most of the qualifying buckets (ties go to the lower rate).
- Earnings sit `PENDING` for 30 days and then become `AVAILABLE`. The payout on the 5th pays the `AVAILABLE` balance, with a $25 minimum; anything smaller rolls over. In practice month M's per-mentee earnings are paid on the 5th of month M+2.
