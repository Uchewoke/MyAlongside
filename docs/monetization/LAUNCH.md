# Pricing v2, Mentor Payouts & Credentialing: Launch Guide

Branch: `feature/pricing-payouts-credentialing`. Plan and the conflicts with the brief: [PLAN.md](PLAN.md).

Everything sits behind three flags, all **off** by default: `pricing_v2`, `credentialing_v2`, `mentor_payouts`. With all three off, users see exactly what they see today. This is covered by `tests/billing/flags-off.routes.test.ts`. The one exception is the crisis **Escalate** button in chat, which is safety-critical and always on.

## What changed

| Area | Where |
|---|---|
| Config: every price, rate, cap and threshold | `backend/src/config/monetization.ts`. Admins can override values via `PlatformSetting` |
| Schema: 30 tables, RLS on all of them, append-only `AuditLog` and pool ledger | `backend/prisma/migrations/20261124000000_monetization_v2` |
| RLS context helper | `backend/src/lib/rls.ts` (`withRls`) |
| Pricing, entitlements, gifts, sponsors, scholarships, live sessions, webhooks | `backend/src/services/billing/*`, `routes/billing.routes.ts` |
| Matching by level and caps | `backend/src/services/matching/eligibility.ts`. Applied in `match`, `mentor` and `message` controllers |
| Credentialing ladder, LMS, vendors, FCRA flow, credentials, quality | `backend/src/services/credentialing/*`, `routes/credentialing.routes.ts` |
| Earnings rules, payouts, Connect, clawbacks | `backend/src/services/payouts/*`, `routes/payouts.routes.ts` |
| Admin APIs | `backend/src/routes/admin-monetization.routes.ts` |
| Jobs | `backend/src/jobs/run.ts` plus `backend/deploy/systemd/myalongside-job*` |
| Web pages | `/sessions` (book, join, confirm; mentor availability), `/pricing`, `/pricing/gift`, `/redeem`, `/dashboard/billing`, `/mentor/ladder`, `/mentor/training/[key]`, `/mentor/earnings`, `/mentors/earn`, `/sponsor-report` |
| Admin console | `/monetization` (overview + flags), `/pricing`, `/sponsors`, `/credentialing`, `/safety`, `/payouts` |

## New environment variables (backend)

| Variable | Notes |
|---|---|
| `DATA_ENCRYPTION_KEY` | **Required.** 32 random bytes, base64. Encrypts credential numbers and gift codes. Losing it makes those unreadable, so store it in your secrets manager. |
| `FILE_URL_SIGNING_KEY` | **Required.** 32+ random characters. Signs 5-minute document URLs. |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | Secret for the Connect endpoint `/api/stripe/connect-webhook` (`account.updated`). |
| `DOCUMENT_STORAGE` | `local` (default, one VM) or `s3` (AWS S3 or Cloudflare R2). Use `s3` before running more than one API instance. |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_SSE`, `S3_KEY_PREFIX` | For `DOCUMENT_STORAGE=s3`. The bucket must be private, with keys scoped to that bucket only. For R2: `S3_REGION=auto` and `S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`, no `S3_SSE`. For AWS: omit `S3_ENDPOINT` and set `S3_SSE=AES256`. Browsers only get 5-minute presigned download links. |
| `CREDENTIAL_STORAGE_DIR` | Private document directory. Must sit outside the web root on an encrypted, backed-up disk, and appear in the systemd `ReadWritePaths`. |
| `IDENTITY_PROVIDER` | `stripe` in production (`mock` is refused in production). |
| `BACKGROUND_CHECK_PROVIDER`, `CHECKR_API_KEY`, `CHECKR_PACKAGE` | `checkr` in production. Point the Checkr webhook at `/api/credentialing/webhooks/background`. |
| `VIDEO_PROVIDER` | **`jaas`** (Jitsi Meet hosted by 8x8; the provider named in the privacy policy). `daily` is also supported, but switching means updating the privacy policy. `mock` (public meet.jit.si) is dev-only and refused in production. |
| `DAILY_API_KEY`, `DAILY_DOMAIN` | For `daily`. Rooms are private, max 2 people, expire after the session; each person gets their own token. |
| `JAAS_APP_ID`, `JAAS_KEY_ID`, `JAAS_PRIVATE_KEY` | For `jaas`. Upload the matching public key in the JaaS console. |
| `NEXT_PUBLIC_VIDEO_ORIGINS` (web build) | The provider origin the browser may frame and give camera/mic, e.g. `https://myalongside.daily.co` or `https://8x8.vc`. Defaults to public Jitsi (dev only). |
| `SAFETY_NOTIFY_TO` | Recipients for incident and crisis escalation emails (falls back to `NOTIFY_TO`). |
| `FEATURE_PRICING_V2` / `FEATURE_CREDENTIALING_V2` / `FEATURE_MENTOR_PAYOUTS` | Optional env defaults. Admin console toggles win. |

`STRIPE_PRICE_LIVE_EVENT` (already present) is now also the legacy Companion price.

## Launch checklist

### Before anything ships
- [ ] **Legal review**:
  - The mentor agreement, Code of Conduct and FCRA disclosure/authorization are all marked PLACEHOLDER in `backend/src/services/credentialing/training-content.ts`.
  - The pre-adverse and final adverse-action email copy in `credentialing.service.ts`.
  - The state-specific background-check notices.
  - The independent-contractor classification.
  - Bump `credentialing.agreementVersion` once the final text is in.
- [ ] **Clinical/peer-support review** of all 14 training modules, especially crisis and mandated reporting. The content is a draft. Bump each module's `version` after edits.
- [ ] **DB role has no `BYPASSRLS`.** Run `SELECT rolname, rolbypassrls, rolsuper FROM pg_roles WHERE rolname = current_user;` as the app's connection user. Both values must be `false`. On Neon, run the app as a dedicated role you create (`CREATE ROLE myalongside_app LOGIN PASSWORD '…' NOBYPASSRLS;`) that **owns** the tables, or is granted them. Don't use a role with `BYPASSRLS`. If the role bypasses RLS, the policies are silently skipped. The application-level checks still hold, but you lose the second layer.
- [ ] Generate `DATA_ENCRYPTION_KEY` and `FILE_URL_SIGNING_KEY` and add them to `backend/.env` on the VM.
- [ ] Document storage: either create `CREDENTIAL_STORAGE_DIR` (owner `deploy`, mode 700) and add it to `ReadWritePaths` in both systemd units, **or** set `DOCUMENT_STORAGE=s3` with a private S3/R2 bucket (block public access, bucket-scoped keys, versioning on).

### Deploy (flags still off)
- [ ] Merge, then deploy. `deploy.sh` runs `prisma migrate deploy`. The migration is purely additive, so it's safe with existing data.
- [ ] `npm run stripe:sync --workspace=backend` with the **test** key against the **staging** database first, then with the **live** key against the **production** database. Never use both keys on one database: the sync stops without changing anything if it finds prices from another Stripe account or mode. It's idempotent: it creates the products and prices and maps the legacy $5.99 price to Companion.
- [ ] `npm run seed:training --workspace=backend`.
- [ ] `npx ts-node scripts/backfill-legacy-subscribers.ts --dry-run`, then run it without `--dry-run`. It only reads from Stripe and changes no billing.
- [ ] In the Stripe dashboard, add these events to the existing webhook endpoint:
  - `checkout.session.completed`
  - `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
  - `invoice.paid`, `invoice.payment_failed`
  - `charge.refunded`, `charge.dispute.created`
  - `identity.verification_session.verified`, `identity.verification_session.requires_input`, `identity.verification_session.canceled`

  Then create a **Connect** webhook endpoint for `account.updated` → `/api/stripe/connect-webhook`.
- [ ] Enable Stripe Connect (Express), Stripe Identity, and the Customer Portal settings for pause and plan switching.
- [ ] Video (**needed before this deploy, not just before the flags**: chat video calls also use the provider now, and production refuses the public dev fallback): create the Daily (or JaaS) account, set `NEXT_PUBLIC_VIDEO_ORIGINS` for the web build, set `VIDEO_PROVIDER` and its keys, and confirm in the provider dashboard that recording is disabled on your plan. If you need a BAA, check the provider offers one on your plan.
- [x] Privacy policy updated (24 Nov 2026) to name Jitsi Meet hosted by 8x8.
- [ ] Have counsel confirm the privacy policy wording, and send the 14-day change notice (email + in-app banner) that the policy promises in section 10, before this ships.
- [ ] Copy the updated `backend/deploy/nginx/api.myalongside.com.conf` to the server (keep certbot's changes), then run `nginx -t && systemctl reload nginx`. Without it, credential documents over 256 KB are rejected, and clients can fake the IP address used in audit logs and rate limits.
- [ ] Install the systemd timers (see the header of `myalongside-job@.service`).

### Turn on, in this order
1. [ ] `credentialing_v2`: lets existing mentors start climbing the ladder. Safety pauses, overdue-recertification pauses and the mentee caps apply to new and reactivated matches from this step. Existing active matches aren't removed, but mentors already at the cap drop out of matching, so check their load first. **Decision needed:** existing mentors start at Level 0 (`credentialing.grandfatherLevel`). While `pricing_v2` is also on, unleveled mentors drop out of matching. Give them time to reach Level 1 before step 2, or set a different grandfather level knowingly.
2. [ ] `pricing_v2`: set `pricing.trialAnchorDate` to the launch date first, so existing free users get a fresh 30-day trial instead of an instant paywall.
3. [ ] `mentor_payouts`: once you have Level 2+ mentors and paid mentees. The first payout batch appears on the 5th. Earnings are held 30 days, so month M's per-mentee pay lands around the 5th of M+2.

### Stripe test-mode end-to-end (manual, before live)
The full step-by-step run (exact commands, test cards, staging shortcuts and a results table) is in [STAGING-TESTS.md](STAGING-TESTS.md). The bullets below are the short version.

Not run in this session: there were no Stripe test credentials. Use `stripe listen --forward-to localhost:4000/api/stripe/webhook` and test cards.
- [ ] Subscribe at $3.99, $5.99 and $9.99. Check the $9.99 invoice adds a $4.00 `PRICE_SURPLUS` row to the pool.
- [ ] Yearly Companion, Guide, and the Journey Pass (no renewal; the day-80 email comes from the nightly job).
- [ ] Gift purchase → code email → redeem as another user.
- [ ] Sponsor code redeem; check `/sponsor-report?token=…` shows counts only.
- [ ] Pause (1 month) → `PAUSED`, chat blocked; resume.
- [ ] Guide: book a session → mentor confirms with 45 minutes → wait for or force auto-confirm → nightly job → `GUIDE_SESSION` earning → set `availableAt` back by 30 days → `payouts` job on the 5th (or build a batch from the console) → approve (as a second admin) → execute → transfer to a test Connect account.
- [ ] Refund that charge → the earning shows as a `CLAWBACK`, netting against the next payout.

## Tests

- `npm test`: unit and route tests, no database needed. That covers payout rules (33), entitlements, matching by level, the ladder, LMS grading, expiry reminders, signed URLs and crypto, and the flags-off/auth/step-up surface.
- `npm run test:db` with `MONETIZATION_TEST_DATABASE_URL` set runs against a real Postgres with every migration applied. That covers:
  - RLS: a mentor can't read another mentor's earnings or documents, a user context can't write money rows, the role can't bypass RLS, and the audit log and ledger are append-only.
  - Webhook idempotency, including concurrent duplicates.
  - Earnings → batch → idempotent transfer → $25 roll-over → clawback.
  - Scholarship auto-approval.
  - The nightly job.
  - The credential-expiry downgrade.
  - The sponsor report never revealing who redeemed.

  It refuses any non-localhost URL.

  Windows note: if a shell starts Node with a lowercase drive letter (`c:\…`), Vitest's `vi.mock()` silently stops intercepting imports and tests run against real modules. Normal PowerShell and VS Code terminals use `C:\`. As a safety net, `tests/setup.ts` now pins `DATABASE_URL` to a dead localhost port, and the Stripe and Resend keys to fakes, so no test can ever reach a real database or service even if a mock misses.

  Two-minute local setup:
  ```bash
  createdb -h 127.0.0.1 myalongside_test
  psql -h 127.0.0.1 -c "CREATE ROLE app_user LOGIN PASSWORD 'app' NOBYPASSRLS"
  psql -h 127.0.0.1 -c "ALTER DATABASE myalongside_test OWNER TO app_user"
  DATABASE_URL=postgresql://app_user:app@127.0.0.1:5432/myalongside_test npx prisma migrate deploy --schema backend/prisma/schema.prisma
  MONETIZATION_TEST_DATABASE_URL=postgresql://app_user:app@127.0.0.1:5432/myalongside_test npm run test:db
  ```

## Known gaps and follow-ups

- **SMS:** gift codes go out by email only.
- **Checkr:** the adapter follows Checkr's documented candidate/invitation/webhook flow. Verify the field names and your package slug against your account before going live.
- **Partial refunds** are logged as `BILLING_PARTIAL_REFUND_NEEDS_REVIEW` for an admin adjustment. Only full refunds and disputes claw back automatically.
- `/mentors/earn` renders inside the dashboard layout, as `/mentors/[id]` already does, because it lives under `app/mentors/layout.tsx`.
- **Mentor name exposure:** the existing mentor list and profile already return `User.name`. The new credential data never adds legal names, but decide whether mentor display names should follow `displayNameMode`.
- **Active weeks** use fixed calendar buckets (days 1–7, 8–14, 15–21, 22–28, 29–end, in UTC). That's deterministic and documented in `services/payouts/rules.ts`.
