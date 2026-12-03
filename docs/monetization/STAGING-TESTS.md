# Staging Test Guide: Pricing, Payouts, Credentialing, Video

A hands-on run-through of every new flow against **real test-mode services** (Stripe test mode, 8x8 JaaS, and optionally S3/R2), before anything reaches production. Budget about half a day. Work top to bottom: later sections reuse the users and data you create earlier.

Record each check in the results table at the end. If a step fails, note what you saw (screenshot plus the backend log line) and keep going where you can.

> **Never point this at the production database or live Stripe keys.** Use a separate Neon branch (or a local Postgres) and Stripe **test** keys only. Every key in this guide starts with `sk_test_` / `pk_test_`.

---

## 0. Set up staging (about 45 min)

### 0.1 Accounts you need
| Service | What to create | Notes |
|---|---|---|
| Stripe | Test mode (toggle top-right in the dashboard) | Turn on **Connect** (Express) and **Identity** in test mode. Install the [Stripe CLI](https://stripe.com/docs/stripe-cli) and run `stripe login`. |
| 8x8 JaaS | An app at jaas.8x8.vc | Note the **App ID** (`vpaas-magic-cookie-…`). Create an **API key**: download the private key and note the **Key ID**. |
| Neon | A new branch, e.g. `staging` | Copy its connection string. Not the production branch. |
| S3 or R2 (optional) | A private bucket plus a key scoped to it | Only if you'll use `DOCUMENT_STORAGE=s3`. |
| Resend (optional) | Any verified sender | Without it, emails (gift codes, reminders) are logged, not sent. Everything else still works. |

### 0.2 Backend `.env` (staging copy)
Put this in `backend/.env` on the machine you test from (never commit it):

```bash
DATABASE_URL=postgresql://…neon staging branch…
JWT_SECRET=<any long random string>
JWT_REFRESH_SECRET=<another long random string>
WEB_URL=http://localhost:3000
ADMIN_URL=http://localhost:3001
API_BASE_URL=http://localhost:4000
ADMIN_SERVICE_TOKEN=<random>          # same value in apps/admin env

# Stripe (TEST keys)
STRIPE_SECRET_KEY=sk_test_…
STRIPE_WEBHOOK_SECRET=whsec_…         # from `stripe listen` (step 0.4)
STRIPE_CONNECT_WEBHOOK_SECRET=whsec_… # same value as above when using `stripe listen`
STRIPE_PRICE_LIVE_EVENT=price_…       # a test $5.99/month price, to test the legacy mapping

# New features: all three flags ON for staging
FEATURE_PRICING_V2=true
FEATURE_CREDENTIALING_V2=true
FEATURE_MENTOR_PAYOUTS=true

# Secrets (generate: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
DATA_ENCRYPTION_KEY=<32 bytes base64>
FILE_URL_SIGNING_KEY=<32+ random chars>

# Credentialing vendors: mock on staging (real Checkr comes later)
IDENTITY_PROVIDER=mock                # or "stripe" to test real Stripe Identity (test mode)
BACKGROUND_CHECK_PROVIDER=mock
ALLOW_MOCK_PROVIDERS=true
MOCK_BACKGROUND_WEBHOOK_SECRET=<16+ random chars>

# Video: 8x8 JaaS
VIDEO_PROVIDER=jaas
JAAS_APP_ID=vpaas-magic-cookie-…
JAAS_KEY_ID=…
JAAS_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----"

# Documents: local disk (default), or s3 for section 9
DOCUMENT_STORAGE=local
CREDENTIAL_STORAGE_DIR=./.private-storage

SAFETY_NOTIFY_TO=you@example.com
```

Web app env (`apps/web/.env.local`):
```bash
NEXT_PUBLIC_API_BASE=http://localhost:4000
NEXT_PUBLIC_VIDEO_ORIGINS=https://8x8.vc
```

### 0.3 Database, catalog, seed data
From the repo root:
```bash
npm install
npm run prisma:migrate:deploy                       # applies all migrations to the staging DB
npm run stripe:sync --workspace=backend             # creates test Products/Prices + DB catalog
npm run seed:training --workspace=backend           # 14 training modules
npm run admin:create --workspace=backend -- admin1@test.local 'Str0ng!pass1' "Admin One"
npm run admin:create --workspace=backend -- admin2@test.local 'Str0ng!pass2' "Admin Two"
```
You need **two** admins: payout batches must be approved by a different admin than the one who created them. Enroll MFA for both at the first admin login; money actions ask for a fresh code.

**Check:** run `stripe:sync` a second time. It should create nothing new (idempotent).

### 0.4 Run everything (four terminals)
```bash
npm run dev:backend
npm run dev:web
npm run dev:admin
stripe listen --forward-to localhost:4000/api/stripe/webhook \
              --forward-connect-to localhost:4000/api/stripe/connect-webhook
```
Copy the `whsec_…` that `stripe listen` prints into **both** `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET`, then restart the backend.

### 0.5 Test users
Sign up at http://localhost:3000/signup with these (any password):

| Name | Email | Role |
|---|---|---|
| Mia Mentee | mia@test.local | seeker (default) |
| Sam Seeker | sam@test.local | seeker |
| Gabe Gift | gabe@test.local | seeker |
| Grace Guide | grace@test.local | becomes MENTOR (below) |
| Carl Companion | carl@test.local | becomes MENTOR (below) |
| Gina Grad | gina@test.local | seeker, later a mentor (sections 2.8 and 4.6) |

Make Grace and Carl mentors (staging shortcut; in production this goes through the dual-control role change):
```sql
UPDATE "User" SET role = 'MENTOR' WHERE email IN ('grace@test.local', 'carl@test.local');
```
They need to log out and back in after this.

### 0.6 How to look at the new tables
The new tables enforce row-level security. A plain `SELECT` returns **zero rows** by design. To read them in psql or the Neon SQL editor, wrap queries like this:
```sql
BEGIN;
SELECT set_config('app.role', 'SYSTEM', true);
SELECT * FROM "Subscription" ORDER BY "createdAt" DESC LIMIT 5;   -- any query here
ROLLBACK;
```
Every SQL snippet below that touches a new table assumes this wrapper.

### 0.7 Stripe test cards
| Card | Behavior |
|---|---|
| `4242 4242 4242 4242` | Succeeds |
| `4000 0000 0000 0259` | Succeeds, then is **disputed** automatically |
| `4000 0000 0000 9995` | Declined (insufficient funds) |

Use any future expiry date, any CVC and any ZIP.

---

## 1. Flags off: nothing changes (10 min)

Do this first, before relying on the flags being on.

1. Set the three `FEATURE_…` values to `false` and restart the backend. Also make sure the admin console has no overrides: `/monetization` should show all three flags OFF.
2. Check as Mia:
   - The sidebar shows the old items only, with no **Billing**, **Live Sessions**, **Mentor Ladder** or **Earnings**.
   - `/dashboard/paywall` looks exactly as before.
   - `/pricing` shows "See your current options on the upgrade page".
   - Chat works as before.
3. `GET http://localhost:4000/api/billing/features` returns all `false`.
4. Set the flags back to `true` and restart. The new nav items appear within about 30 seconds.

---

## 2. Mentee pricing (60 min)

### 2.1 Free trial
- As **Mia** (new account), open `/dashboard/billing` → **Free trial — ends <date ~30 days out>**.
- Find a mentor and send a message: it works.

### 2.2 Choose-your-price Companion ($9.99) → surplus funds the pool
1. As **Mia**: `/pricing` → Companion → pick **$9.99** → **Choose Companion** → pay with `4242…`.
2. You land on `/pricing/success`. `/dashboard/billing` shows **Companion · $9.99 / month · renews …**.
3. **Check (SQL):**
   ```sql
   SELECT status, source FROM "Subscription" WHERE "userId" = (SELECT id FROM "User" WHERE email='mia@test.local');
   SELECT type, "amountCents" FROM "ScholarshipPoolEntry" ORDER BY "createdAt" DESC LIMIT 1;   -- PRICE_SURPLUS 400
   ```
4. **Admin** `/monetization`: MRR includes $9.99, and the choose-your-price mix shows `$9.99: 1`.

### 2.3 The other prices
Repeat 2.2 with fresh accounts for **$3.99**, **$5.99**, **yearly $59**, **Guide $19.99** and the **Journey Pass $39**.
- The $3.99 and $5.99 prices create **no** pool surplus.
- The Journey Pass is a one-time payment. `/dashboard/billing` shows it ends in about 90 days and doesn't renew.

### 2.4 Pause instead of cancel
1. As **Mia**: `/dashboard/billing` → **Cancel plan**. You should be offered **Pause 1 month / Pause 2 months** first.
2. Choose **Pause 1 month**. The status reads **paused until …**, and in the Stripe dashboard the subscription shows *Collection paused*.
3. Send a chat message as Mia → blocked with **"Your free trial has ended. Choose a plan…"** (paused means no chat).
4. Click **Resume now** → active again; chat works.
5. Cancel for real: **Cancel plan → No thanks, cancel → Confirm cancel** → shows **ends <period end>**.

### 2.5 Gift a Companion
1. As **Gabe**: `/pricing/gift` → **3 mo** → recipient `sam@test.local` → pay `4242…`.
2. The success page shows a code like `GIFT-XXXX-XXXX-XXXX`. It's also listed in Gabe's `/dashboard/billing` under **Gifts you've given**.
3. As **Sam**: `/redeem` → paste the code → **"You're on Companion for 3 months…"**.
4. Try the same code again as another user → **"already been used"**.
5. Gabe's list shows **redeemed**, and **never shows who** redeemed it.

### 2.6 Sponsor codes (B2B2C)
1. **Admin** `/monetization/sponsors` → Add sponsor (e.g. "Test Law Firm", attorney). **Copy the report link shown once.**
2. Create a code: plan Companion, 3 months, **1 seat**, expiring next month.
3. A fresh user redeems it at `/redeem` → success. A second fresh user → **"All seats for this code have been used."**
4. Open the report link → shows **Redeemed 1 of 1**, and **no names or emails anywhere** on the page.

### 2.7 Pay It Forward: donation, then scholarship
1. As **Gabe**: `/pricing` → Pay It Forward → **Donate** $10 → pay. `/pricing?donated=1` shows the thank-you.
2. Use a **fresh account past its trial** for the scholarship. Either create the user and backdate it: `UPDATE "User" SET "createdAt" = now() - interval '40 days' WHERE email='…';`, or use any user without a plan.
3. As that user: `/pricing` → **Request a month**, with a sentence of reason → **"You've been gifted a free month…"** (auto-approved because the pool is funded).
4. `/pricing` header: **"1 months gifted this month"** (or more).
5. **Admin path:** drain the pool with an adjustment in `/monetization/sponsors` (e.g. -5000), then request again from another user → **"we'll review"**. Approve it in the admin queue → approved. Repeat with a user who **subscribes before you approve** → the console says **"already has an active plan… closed"** and the row leaves the queue.

### 2.8 Graduate → Mentor (finished in 4.6)
Sign up one more user, **Gina Grad** (`gina@test.local`), and give her a paid Companion month (as in 2.2, any price). Then: `/dashboard/billing` → **Mark my journey complete** → the **Become a mentor** link appears.

---

## 3. Refunds and disputes (20 min)

### 3.1 Full refund
1. Make a fresh Companion subscription ($5.99, `4242…`).
2. Stripe dashboard → Payments → that payment → **Refund** (full).
3. **Check:** `SELECT status FROM "SubscriptionPayment" WHERE "stripeChargeId" = 'ch_…';` → `REFUNDED`. If that payment funded any mentor earnings, they're `REVERSED` or `CLAWBACK` (see 6.5).

### 3.2 Dispute
1. Subscribe with `4000 0000 0000 0259`. Stripe opens a dispute automatically within a minute.
2. **Check:** the payment status is `DISPUTED`.

### 3.3 Partial refund
Refund **$1** of a payment. **Check:** nothing is clawed back, and the AuditLog has `BILLING_PARTIAL_REFUND_NEEDS_REVIEW`.

### 3.4 Legacy $5.99 subscribers
1. In the Stripe dashboard, create a subscription for a test customer on the **`STRIPE_PRICE_LIVE_EVENT`** price.
2. `npx ts-node scripts/backfill-legacy-subscribers.ts --dry-run` (from `backend/`) → lists it. Run it again without `--dry-run`.
3. **Check:** a `Subscription` row on plan COMPANION, `priceOption.isLegacy = true`, and the Stripe subscription itself is **unchanged**.

---

## 4. Mentor credentialing (60 min)

Mock providers on staging: the ID check and background check are simulated. Do these steps as **Carl**.

### 4.1 Apply and verify
1. `/mentor/ladder` → **Application**: write 100+ characters → Submit.
2. **ID verification** → **Verify my ID** → (mock) the ladder reloads with a **Pass** button → Pass. The step turns green.
   *To test real Stripe Identity instead, set `IDENTITY_PROVIDER=stripe`. Stripe's test-mode page lets you choose a verified or failed outcome.*
3. **Background check** → read the disclosure → authorize with a typed name. The step shows as in progress.
4. Simulate the vendor result. Find Carl's mock report id:
   ```sql
   SELECT "vendorReportId" FROM "BackgroundCheck" ORDER BY "createdAt" DESC LIMIT 1;
   ```
   ```bash
   curl -X POST http://localhost:4000/api/credentialing/webhooks/background \
     -H "Content-Type: application/json" -H "x-mock-signature: $MOCK_BACKGROUND_WEBHOOK_SECRET" \
     -d '{"id":"evt_test_1","reportId":"mock_rpt_…","result":"CLEAR"}'
   ```
   The step is now **passed**. Resend the same curl → `"duplicate"`.
5. **Video interview** → request with some times.
6. **Agreements** → open and sign both (typed name).

### 4.2 Training
Open each **core** module at `/mentor/training/<key>`. Answer correctly to pass (the answers are the `answerIndex` values in `backend/src/services/credentialing/training-content.ts`). Also try one with a wrong answer: you get the score and **"you need 85%"**, and retaking it works.

### 4.3 Admin review → Level 1
**Admin** `/monetization/credentialing`:
- **Steps waiting**: mark *lived experience* and *video interview* **Pass**.
- **Ready for a level grant**: Carl → **Grant level 1**.
- **Check** Carl's profile as Mia at `/mentors/<carl-id>`: badge **Verified Peer**, plus a "Lived it: …" badge if he has a life event marked survived. **No legal name, credential number or documents appear.**

### 4.4 Adverse action (FCRA)
1. Use another mentor account and repeat 4.1 up to the background check, but send `"result":"CONSIDER"`.
2. **Admin** → Background checks → **Send pre-adverse**. The candidate gets the email (if Resend is set up).
3. **Send final adverse** immediately → refused ("waiting period hasn't ended").
4. Shortcut the wait: `UPDATE "BackgroundCheck" SET "preAdverseSentAt" = now() - interval '10 days' WHERE id='…';` → **Send final adverse** → the step shows **FAILED**.
5. Resend a `CLEAR` vendor webhook for that report → response `"ignored"`. The status stays final, and AuditLog has `CREDENTIAL_BG_VENDOR_UPDATE_IGNORED`.

### 4.5 Jump to Level 3 for the payout tests (staging shortcut)
Probation (90 days) and the 20 hours make Level 2 slow to reach for real. For the next sections:
```sql
INSERT INTO "MentorCredentialProfile" (id, "userId", level, "updatedAt")
SELECT gen_random_uuid()::text, id, 3, now() FROM "User" WHERE email = 'grace@test.local'
ON CONFLICT ("userId") DO UPDATE SET level = 3;
UPDATE "MentorCredentialProfile" SET level = 2 WHERE "userId" = (SELECT id FROM "User" WHERE email='carl@test.local');
```

### 4.6 Graduate credit
1. Make **Gina** a mentor (`UPDATE "User" SET role='MENTOR' WHERE email='gina@test.local';`, then she logs in again).
2. Give her Level 1 directly (staging shortcut): use the insert in 4.5 with `level = 1`.
3. Mark her Level 2 steps passed so the admin can grant it:
   ```sql
   INSERT INTO "CredentialStep" (id, "userId", key, status, "updatedAt")
   SELECT gen_random_uuid()::text, u.id, k, 'PASSED', now()
   FROM "User" u, unnest(ARRAY['application','id_verification','background_check','lived_experience','video_interview','mentor_agreement','code_of_conduct','supervisor_review_1','supervisor_review_2']) AS k
   WHERE u.email = 'gina@test.local'
   ON CONFLICT ("userId", key) DO UPDATE SET status = 'PASSED';
   UPDATE "MentorCredentialProfile" SET "probationStartedAt" = now() - interval '100 days', "mentoringMinutes" = 1500 WHERE "userId" = (SELECT id FROM "User" WHERE email='gina@test.local');
   ```
   She also needs all core and advanced training passed and 5+ ratings of 4.5 or higher. Training is easiest through the UI (4.2). The ladder view at `/mentor/ladder` shows anything still missing.
4. **Admin** → **Grant level 2**. Gina's Stripe customer (Stripe dashboard → Customers) shows a **credit balance** equal to her last paid month. `/dashboard/billing` lists it under **Account credit**.
5. Run the grant again (it's refused as "one level at a time"). There is still exactly **one** credit.

### 4.7 External credential, then expiry
1. As **Grace**: `/mentor/ladder` → Level 3 → submit a credential (any type, number and future date) with a PDF.
2. **Admin** → Credentials → **Show number** (logged) → **Open document** (the link expires in 5 minutes) → tick the checklist → **Verify**.
3. Expire it: `UPDATE "ExternalCredential" SET "expiresAt" = now() - interval '1 hour' WHERE "userId"=(SELECT id FROM "User" WHERE email='grace@test.local');`. Then **don't** run this yet; save it for section 8, after her Guide mentee exists.

---

## 5. Live Guide sessions and video (40 min)

Prerequisites: Grace is Level 3 (4.5), and **Mia** has a **Guide** subscription (subscribe her to Guide at `/pricing`) and an **active match** with Grace (connect from `/find-mentor`).

1. As **Grace**: `/sessions` → **Your weekly availability** → add today's weekday, a window covering the next few hours → Save.
2. As **Mia**: `/sessions` → **Book a session** shows open times (2+ hours ahead) → book one, **Video**.
   **Check:** "2 of 2 left" becomes "1 of 2 left".
3. Make it start now (staging shortcut):
   ```sql
   UPDATE "LiveSession" SET "startsAt" = now() + interval '5 minutes' WHERE status = 'BOOKED' AND "menteeId" = (SELECT id FROM "User" WHERE email='mia@test.local');
   ```
4. Both of them reload `/sessions` → **Join call** → an 8x8 meeting opens in a new tab for each. **Check:**
   - both are in the same room;
   - Mia shows as **Mia** (or **Mentee** if she turned on anonymity in Settings);
   - Grace is the moderator;
   - there is no recording option.
5. After the start time, as **Grace**: **Confirm it happened** → 45. As **Mia**: **Confirm** → the session moves to Past as completed.
6. **Rules to try on a second booking:**
   - Mia cancels with less than 24 hours to go → still counts against the allowance (allowed, with a warning).
   - After the start time: **Cancel** is refused, and after Grace confirms, **"They didn't show"** is refused for Mia (dispute instead) and for Grace.
   - **Dispute** works within 48 hours.
7. Two mentees book the same slot at the same moment → only one gets it (optional; covered by automated tests).

### Chat video
In Mia's chat with any mentor: **Video Call** → an 8x8 frame opens in the corner. The mentor sees **"Video call started · Join"** in the chat → Join → same room. The phone icon starts a **voice-only** call.
**Check (browser devtools, Network):** `GET /api/messages/<id>` contains **no** `callRoomName`.

---

## 6. Earnings and payouts (45 min)

### 6.1 Grace's payout account (Stripe Connect Express, test mode)
As **Grace**: `/mentor/earnings` → **Set up payouts with Stripe**. Stripe's test-mode onboarding offers test values on each screen (a test phone number with a fixed SMS code, and test identity details); use those. For the bank account use the test routing number `110000000` and account `000123456789`.

Back on `/mentor/earnings` → **Refresh status** → **"Ready to receive payouts."**

### 6.2 Session earning
Run the nightly job (from `backend/`):
```bash
npx ts-node --transpile-only src/jobs/run.ts nightly
```
**Check:** Grace's `/mentor/earnings` history shows **guide session $30.00 · pending**.

### 6.3 Skip the 30-day hold (staging shortcut), then release
```sql
UPDATE "EarningEvent" SET "availableAt" = now() - interval '1 minute' WHERE "mentorId" = (SELECT id FROM "User" WHERE email='grace@test.local') AND status = 'PENDING';
```
Run the nightly job again → the earning is now **available**.

### 6.4 Batch: preview → approve → execute
1. **Admin One** `/monetization/payouts` → Period = this month → **Build preview** → Grace **Pay $30.00**. Anyone under $25 is listed as **Skip: rolls over**.
2. **Admin One** → **Approve** → refused ("A different admin must approve").
3. **Admin Two** → **Approve** (enter the MFA code) → **Execute transfers** (MFA again).
4. **Check:**
   - the payout shows PAID with a `tr_…` id;
   - in the Stripe dashboard → Connect → Grace's account → a $30 transfer;
   - Grace's earnings show **paid**;
   - the **CSV** button downloads a row for her.
5. **Donate toggle:** turn on 50% donation for Grace and repeat with a new earning → half goes to the pool (`MENTOR_DONATION`).

### 6.5 Refund after payout → clawback
Refund Mia's Guide invoice that funded the session (Stripe dashboard → Payments → refund).
**Check:** Grace's history shows **clawback -$30.00 · available**, which nets against her next payout. Her next batch preview shows a negative balance carried forward.

### 6.6 Monthly per-mentee pay (optional, slow)
The $2.50 Companion pay needs 3 active weeks in a closed month. On staging, check the dashboard **projection** instead: Carl, with an active Companion mentee who has chatted in 3 different weeks, shows a projected $2.50 for that mentee alias. The full month-close is covered by the automated tests.

---

## 7. Safety and audits (20 min)

1. **Escalate:** in any chat, click **Escalate**. The dialog shows **988 / 911** first → **Alert the safety team** → an email reaches `SAFETY_NOTIFY_TO` (if Resend is set up). AuditLog has `SAFETY_CRISIS_ESCALATED`. Then turn email off (unset `RESEND_API_KEY`, restart the API) and escalate again: the dialog must say the team **couldn't** be alerted, never that it was. Turn email back on afterwards.
2. **Incident report** (no screen yet; use the API). Log in as **Mia** to get a token:
   ```bash
   TOKEN=$(curl -s -X POST http://localhost:4000/api/auth/login -H "Content-Type: application/json" \
     -d '{"email":"mia@test.local","password":"<her password>"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).accessToken')
   curl -X POST http://localhost:4000/api/credentialing/incidents -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
     -d '{"mentorId":"<grace id>","matchId":"<their match id>","category":"boundary_violation","description":"testing the safety flow"}'
   ```
   - If Grace has messaged Mia → `"autoPaused": true`. Grace disappears from `/find-mentor` and her payouts are held.
   - **Admin** `/monetization/safety` → **Start review** (still paused) → **Unsubstantiated** → Grace is back.
   - A report about a mentor who **never** messaged the mentee → `"autoPaused": false`, and nothing is paused at any step, including **Start review**.
   - (Reopening a resolved incident has no button in the console; it's covered by the automated tests.)
3. **Conversation audit:** **Sample this month** → **Read** asks for a reason → the messages show **mentor / mentee** only → record an outcome. AuditLog has `SAFETY_CONVERSATION_READ` with your reason.

---

## 8. Background jobs (15 min)

Run `npx ts-node --transpile-only src/jobs/run.ts nightly` after each setup:

| Setup | Expected after the nightly job |
|---|---|
| Grace's credential expired (4.7 SQL) | Grace drops to **Level 2**; Mia's future sessions are **canceled** with the allowance refunded; their match is **paused**; Mia gets the "find a new Guide" email |
| A credential expiring in 45 days | One **60-day reminder**; a second run sends nothing |
| A Level 1 mentor with `recertDueAt` in the past | `recertPaused = true` (out of matching). Complete the refresher modules plus a CLEAR re-check, run it again → unpaused, new due date one year from today |
| A Journey Pass started 81 days ago (`UPDATE "Subscription" SET "currentPeriodStart" = now() - interval '81 days' …`) | The renewal prompt email, sent once |
| A gift seat past its end date | The subscription is **EXPIRED** |

Also run `hourly` (session reminders and auto-confirm) and `payouts`. The payouts job only acts on the 5th; on other days it reports `"not payout day"`.

---

## 9. Document storage on S3/R2 (optional, 10 min)

1. Set `DOCUMENT_STORAGE=s3` plus the `S3_*` values; for R2 use `S3_REGION=auto` and `S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com`. Restart.
2. Repeat 4.7 steps 1–2. **Check:**
   - the file appears in the bucket under `credentials/<id>/…`;
   - **Open document** downloads it;
   - the same link **fails after 5 minutes**;
   - the bucket has **no public access**.

---

## 10. Admin metrics sanity check (5 min)

`/monetization` should reflect what you did:
- MRR by plan and the choose-your-price mix;
- months gifted;
- mentors by level;
- trial → paid (needs users whose trial ended in the last 30 days, so it may show "—" on a fresh staging DB);
- payout as a percentage of net revenue.

---

## Results

| # | Area | Check | Pass/Fail | Notes |
|---|---|---|---|---|
| 1 | Flags off | Nothing new visible; old paywall intact | | |
| 2.1 | Trial | Free trial and chat | | |
| 2.2 | $9.99 | Subscribed; $4 surplus in the pool; metrics | | |
| 2.3 | Other prices | $3.99/$5.99/yearly/Guide/Journey Pass | | |
| 2.4 | Pause/cancel | Pause offered first; chat blocked while paused; resume; cancel | | |
| 2.5 | Gift | Code issued, redeemed once, buyer can't see who | | |
| 2.6 | Sponsor | Seat limit; report shows counts only | | |
| 2.7 | Pool | Donation; auto-approved scholarship; admin queue incl. "already covered" | | |
| 3.1–3.3 | Refunds | Refund, dispute, partial refund | | |
| 3.4 | Legacy | Backfill maps $5.99 subscribers without billing changes | | |
| 4.1–4.3 | Ladder | Apply → ID → background → training → sign → Level 1 badge | | |
| 4.4 | FCRA | Pre-adverse → wait → final; late vendor event ignored | | |
| 4.6 | Graduate credit | Credited once | | |
| 4.7 | Credential | Upload, verify, 5-minute document link | | |
| 5 | Sessions | Book, join on 8x8 (same room, anonymity, no recording), confirm; cancel/no-show rules | | |
| 5 | Chat video | Video and voice calls; Join button; no room name in the API | | |
| 6.1 | Connect | Onboarding → ready for payouts | | |
| 6.2–6.4 | Payouts | Earning → available → batch (dual approval, MFA) → Stripe transfer → CSV | | |
| 6.5 | Clawback | Refund after payout → clawback nets next payout | | |
| 7 | Safety | Escalate; incident pause rules; audited conversation read | | |
| 8 | Jobs | Expiry downgrade, reminders, recert, Journey Pass prompt, seat expiry | | |
| 9 | S3/R2 | Private upload; link expires | | |
| 10 | Metrics | Numbers match what you did | | |

When everything passes, continue with the production steps in `LAUNCH.md`.
