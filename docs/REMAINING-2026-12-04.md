# Backend: what's left before launch (4 Dec 2026)

Launch date **not set yet** (10 Dec is off, decided 7 Dec 2026); launch covers all of Kerala, then all of India about a week later. This list comes from checking the code on branch `feat/packages-appointments` against the PRD, CLAUDE.md, `docs/AUDIT-FIXES-2026-12-02.md` and the audit plans in `audit-plan/` (git-ignored). Audit IDs (P, S, B, E, N, NV) refer to those files.

**Where things stand.** Typecheck, lint and 522 unit tests (65 suites) pass. Almost every P0 feature has its routes and tests: login, shops, items, offers, coupons, browse, profile, orders, notifications, insights, moderation, admin panel, support, events, likes, videos, appointments, the creator programme and the 10 packages. The items below are what is still missing.

## 1. Decisions needed

- [x] **Banners for launch (decided 4 Dec):** Premium only. The shop owner adds them, up to the package's `maxBanners`, and a manager reviews each one. Built (2.1).
- [ ] **Basic + Delivery and Premium + Delivery on their own:** offered or not? Not offered for now.
- [ ] **Free + Appointments:** does the shop get a staff login? Free has 0 staff by default.
- [ ] **Package prices.** All are ₹0 in the seed. A package priced ₹0 (other than Free) can't be bought online.
- [ ] **Gmail address normalisation** (dots and +tags) against multi-account abuse: proposed, not decided.

## 2. Features

### 2.1 Banners: done 4 Dec 2026
- **Built:** `GET`/`POST /shop/banners`, `PUT /shop/banners/:id`, `POST /shop/banners/:id/end` (owner only); `GET /admin/banners`, `GET /admin/banners/:id`, `POST /admin/banners/:id/action` (managers and above act; support views). Premium only, up to `maxBanners`; every new or edited banner is reviewed; the feed shows a banner only while its shop is live and on Premium and its linked offer is live. `banners` usage added to `GET /shop/billing`. Migration `20261204120000_banner_review` (notification type `banner_update`). PRD U-04, S-24, A-11c and CLAUDE.md rule 19.
- **Checked:** 18 new unit tests, and a local run against the real API, database and storage (create, limits, review, feed, edit, pause, end).
- **Still open:**
  - web app: the shop's banner screen and the admin review queue;
  - support can only view banners; PRD row 98 says support may request a removal (an approval request). Not built.

### 2.2 Shares are not counted: done 6 Dec 2026 (decided 4 Dec, replaces audit E1)
- **Decision:** Share only sends the link to another app (the share sheet, WhatsApp or Copy link). No share count is shown anywhere.
- **Done:** `POST /events` refuses `share`; `shares` is gone from `GET /shop/insights`, `/shop/insights/offers` and `/shop/insights/offers/:id`; the rollup no longer counts shares. Migration `20261206120000_drop_share_counts` drops the `shares` columns and the `share` event type. PRD U-19, S-15, CLAUDE.md rule 15 and PROGRESS.md updated. The web app already sent no share event and showed no count.

### 2.3 Image processing (P6): done 7 Dec 2026 (backend and web app)
- **Done (backend, CLAUDE.md rule 21):** uploads go to a private holding area; `POST …/uploads/confirm` has the worker check the real file type, size and pixel count, turn it upright, drop EXIF (GPS) and write `sm`/`md`/`lg` WebP sizes with a one-year cache header; the original is kept privately. Saved keys must exist. Responses add `sizes`. A daily sweep deletes unused and abandoned files (also covers audit S6's `tmp/` clean-up). `sharp` 0.35.6 added (approved 7 Dec). Checked against local SeaweedFS + Valkey: a 3000 × 2000 sideways JPEG came back upright in three sizes with no EXIF in 0.9 s.
- **Web app done 7 Dec:** `uploadImage` (PUT + confirm) in `@adsapp/api` for shop, catalogue and report photos; `ImageField` shrinks photos in the browser to 2,560 px first (speed only) and shows "Preparing photo…" while confirming; thumbnails and logos load `sizes.sm`, feed photos, banners and the shop cover use `srcSet` (`imageSrcSet` in shared), link previews use `sizes.lg`. The admin app still shows `url` (the medium size), which works.
- **To do:** run `media:backfill` once on staging and production after deploy (`MEDIA_BACKFILL_DRY_RUN=yes` first). The worker must run for uploads to work. Not yet tried end to end in a browser (owner login → upload → save); the backend flow was run against local storage and Valkey. Event and reel-request photo screens aren't built in the web app yet; their confirm endpoints are ready.

### 2.4 Typed API client missing
- **Now:** CLAUDE.md says the web apps call the API only through `packages/shared/src/api`, made by `pnpm api:generate`. Neither the folder nor the script exists.
- **To do:** add the generator, or change the rule to match how the frontend calls the API today.

## 3. Security and stability before launch (Phase 0): code done 6 Dec 2026

| ID | Problem | Fix | Status |
| --- | --- | --- | --- |
| S1 | OTP send limits and wrong-code locks were shared by every login type; `/auth/otp/send` sent a real code to an admin's email | `otpGroup` in `otp.service.ts`: `admin_login` has its own resend wait, send limits and wrong-code lock (keys `otp:*:admin:<channel>:<to>`); public keys are unchanged. `/auth/otp/send` gives an admin's phone or email the decoy (`sendDecoy`), so verify fails like any wrong code | Done, tested (unit + real API: no mail sent) |
| S2 | Admin lockout counted per account only, so anyone could lock an admin out; `ACCOUNT_LOCKED` showed the email was an admin's | Valkey counters by typed email (`ADMIN_LOCKOUT`): 5 wrong per (email, IP) lock that IP out for 15 minutes. The email never locks: after 10 wrong from all IPs in an hour, every login for it needs Cloudflare Turnstile (`CAPTCHA_REQUIRED { siteKey }`; the admin app shows the widget and sends `captchaToken`). Unknown emails behave the same. The DB columns `failedAttempts`/`lockedUntil` are no longer read (dropping them is a later migration) | Done, tested (unit, real API + real Cloudflare test keys, admin app in a browser). **Before production:** create the Turnstile widget in Cloudflare and set `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` (the API won't start in production without them) |
| P4 | SMTP had no timeouts | `SMTP_LIMITS` in `mail.module.ts`: connection 10 s, greeting 10 s, socket 20 s, 5 pooled connections. Later: non-OTP mail through a BullMQ `mail` queue | Done |
| P5 | The 15-minute stats job scanned whole tables | Migration `20261206150000_rollup_time_indexes`: `created_at` on `coupon_claims`, `orders`, `follows`; partial `coupon_claims (redeemed_at) WHERE redeemed_at IS NOT NULL` and `order_status_events (created_at) WHERE status = 'delivered'` (SQL only) | Done, applied locally, no schema drift |
| B5 | An approved extend or cancel acted on a subscription that changed after the request | `subscription-change.ts`, called by `ApprovalsService.approve`. The request now stores `seen` (status, cancelAtPeriodEnd). At approval the request is closed as rejected ("Subscription changed: …"), the requester told and `SUBSCRIPTION_CHANGED` (409) returned when the subscription ended, was set to end (extend), or the shop has a newer subscription of the same kind since the request | Done, tested. Admin app: show `SUBSCRIPTION_CHANGED` and refresh the queue |
| P2 | No edge rate limit | Cloudflare rate-limit rules, per IP, on the API host (keep them looser than the API's own limits; Indian carriers put many users behind one IP): `/auth/` about 60 a minute, `/browse/` about 300 a minute, `/events` about 120 a minute; action Block for 10 minutes. **Changed 16 Dec 2026:** the free plan allows one rule (10-second count, path only, can't tell the hosts apart), so these can't be made, and the API already limits them per IP. The one rule goes to the server-rendered shop, offer, event and video pages, which reach the API with `SSR_BROWSE_KEY`: 100 per 10 s per IP, Managed Challenge (settings in `infra/deploy/README.md` step 4) | To do in the Cloudflare dashboard |

Already done in code: N1, N2, N4, N6, P3 (pool and timeouts), S3 (IPv6 per /64), and most of P1/N3 (per-IP browse limits, empty answer outside areas, single-flight, no cache for `q`). The compact `[id, score]` cache is skipped on purpose.

## 3a. All-India scale: code done 7 Dec 2026

A test on 7 Dec with India-sized data (100,000 live shops, 300,000 offers; 90,000 offers inside 30 km of Kochi) found five backend problems. Fixed and measured again on the same data:

| Problem | Fix | Result |
| --- | --- | --- |
| "Popular" ranked only the nearest 1,000 offers: 30 km acted like 1.5 km in a busy city | `candidateIds` (`browse-queries.ts`): the DB picks the top 1,000 in the list's own order (score, newest or nearest), ranking on a few columns first and loading full rows only for those ids. Feed, shops, events, videos | Page 1 matched an independent ranking of all 90,000 offers; candidates now reach 13.9 km |
| The cache stored whole 1,000-item lists (1.25 MB) and parsed them on every request: about 80 requests a second per process | `BrowseCache` (`browse-cache.ts`): one Valkey list element per item, photos stored as keys, each request reads only its page | Cached feed 79 → 1,059 req/s; median 452 → 45 ms; lists about half the size |
| Per-IP limits (OTP 20 per 10 min, browse 120 a minute) block users behind carrier NAT | `IPV4_SHARED_FACTOR` (default 5): IPv4 addresses get 5× every per-IP limit; IPv6 per /64 unchanged | |
| Analytics writer capped at 2,000 events a second | The flush drains for up to 8 s each run and warns about a backlog | |
| One API process in production | `API_REPLICAS` (default 2) in `compose.app.yml`; Caddy balances over all API containers (`dynamic a`); `deploy.sh` waits for all of them | Caddy and Compose configs validated |

Still open:
- [ ] **Database pool for 2 API containers:** 2 × `DB_POOL_MAX` + worker + 2 = 27 > the 1 GiB cluster's ~22. Set `DB_POOL_MAX=7` or take a larger cluster (README §1).
- [ ] **Cache misses in very dense places** cost about 0.3–0.45 s of DB time each (they score every offer in the circle): about 26 a second on a laptop database. Watch it in the staging load test; a read replica (E2) is the next step if needed.
- [ ] **Text search** (never cached) about 26 a second on the same test; same as above.
- [x] **Shop invoices were rendered from the shop's current details**, so they could change after they were issued. Fixed 7 Dec 2026: `InvoiceService.buyer` stores the shop's name, owner's name, address and pincode state on the payment (`buyerName`, `buyerContact`, `buyerAddress`, `placeOfSupply`) in the transaction that marks it paid (plans, add-on, WhatsApp packs); event payments store the poster's name. Migration `20261208120000_freeze_invoice_buyer` freezes invoices issued before it. Invoices render only the stored buyer (the live shop is a fallback for rows without one).
- [ ] **Daily caps:** `WHATSAPP_CODE_DAILY_LIMIT` (2,000, phone codes) and `WHATSAPP_DAILY_LIMIT` (5,000, order alerts) are too low for Kerala- and India-wide launch; set real values in production.
- [x] `shop_daily_stats` gets one row per shop per day even without activity (about 1 million rows a day at India scale). Fixed 10 Dec 2026: rows only for shops with activity that day, rewritten only when a number changed (LIM-13).

## 4. Billing, before online payment is switched on: code done 7 Dec 2026

Needed only once the Razorpay keys are live. Until then plans are granted by hand.

- [x] **B1: a late payment revives a dropped checkout.**
  - `CheckoutService.dropUnfinished` asks Razorpay about each unfinished checkout first:
    - paid after all: it is switched on and no new checkout opens (`CHECKOUT_ALREADY_PAID`);
    - authorised for a later start: kept as scheduled;
    - otherwise: cancelled at Razorpay, so its link can't be paid later.
  - `activate()` never switches a cancelled or expired row back on. `LatePaymentService` records the payment without an invoice, refunds it, cancels the Razorpay subscription and sends one Discord alert.
  - One checkout at a time per shop: a Valkey lock (`billing:checkout:<shopId>`, 60 s), `CHECKOUT_IN_PROGRESS`. Not a DB row lock: a Prisma transaction times out after 5 s, and a checkout makes Razorpay calls of up to 15 s each.
- [x] **B2: a failed cancel at Razorpay is only logged.** `RemoteCancelService`:
  - a failed cancel sets `remoteCancelPending` and queues a `billing.cancel-remote` job (8 tries over about 2 hours);
  - the flag clears on success or on the `subscription.cancelled` webhook;
  - after the last try, a Discord alert.
- [x] **B3: a downgrade takes effect at once.** A lower package (`packageRank`) now starts when the current paid month ends (Razorpay `start_at`). The current package is set to end at cycle end only once the new checkout is authorised (verify or the `subscription.authenticated` webhook, `markScheduled`), so an abandoned checkout changes nothing. Upgrades stay immediate.
- [x] **B4: a scheduled plan can't be stopped.**
  - `GET /shop/billing` has `scheduled` (package, `startsAt`);
  - `POST /shop/billing/cancel { kind: plan }` also cancels it;
  - buying a package already scheduled gives `ALREADY_SUBSCRIBED`;
  - "Resume" is buying the ending package again.
  - Still to do in the web app: show `scheduled` and the Resume button (frontend, after the backend).
- [ ] **Test in Razorpay test mode once.** Needs the test keys. Run each flow: a new package, an upgrade, a downgrade (check `start_at` and that the old package ends at the month end), cancelling a scheduled package, and paying an old checkout link after a new checkout (it must be refunded). So far the flow has only been run against a local mock and unit tests.

## 5. Staging and deployment checks

**Done 6 Dec 2026:** `infra/deploy/`: production compose files (app Droplet: Caddy + API; worker Droplet), staging compose file (everything on one Droplet, with PgBouncer in transaction mode and two Valkeys), `Caddyfile`, `deploy.sh`, env templates and the runbook `infra/deploy/README.md`. Compose files and Caddyfile validated; the image builds and runs migrations and the seed. Fixed on the way:
- **Database SSL:** `sslmode=require` would not have connected (pg 8.23 verifies the certificate; DigitalOcean's CA isn't trusted by default). Production now uses `sslmode=verify-full&sslrootcert=/certs/db-ca.crt`.
- **Seed in production:** it needed `tsx`, which isn't in the image, so production would have started with no packages or categories. Moved to `src/cli/seed.ts`; the image runs `node dist/cli/seed.js` (`deploy.sh … --seed`).
- **NV1 (client IP):** Caddy trusts only Cloudflare's ranges and passes `CF-Connecting-IP`; the API uses `TRUST_PROXY=1` (the old note said 2).
- `.gitignore` covers the real `api.env` files and `certs/` on the servers.

Still to do, on the servers (checklist in `infra/deploy/README.md` §4):
- [ ] Create the DigitalOcean resources (PRD §13.2 + README §1): two Valkeys (main `noeviction`, cache `allkeys-lru`), the database pool (size ≥ 17), Spaces buckets, registry, Cloudflare origin certificate and Turnstile.
- [ ] NV1 on staging and production: the admin login from a phone shows the phone's IP.
- [ ] PgBouncer on staging: run real flows; no `prepared statement` errors. (A local PgBouncer test was not run.)
- [ ] N7, private screenshots: CDN and direct URLs 403, the admin's link 200; record the bucket policy.
- [ ] Load test `/browse/feed` with about 2,000 seeded offers.
- [ ] Upload checks: size and type limits on Spaces.
- [ ] Frontend images (web, admin) and CI/CD: not built yet.

## 6. External setup and env vars

| Needed for | Env vars | Status |
| --- | --- | --- |
| Phone OTP by WhatsApp (no SMS/MSG91 since 7 Dec 2026) | `WHATSAPP_ENABLED` + the `WHATSAPP_*` keys, template `adsapp_verification_code` (authentication) approved | Waiting for Meta business verification; email OTP works meanwhile |
| Google sign-in | `GOOGLE_CLIENT_IDS` | Create in Google Cloud Console |
| Razorpay (KYC first) | `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Webhook to `<API>/webhooks/razorpay`: subscription.*, payment.captured, order.paid, payment.failed, refund.processed |
| GST invoices | `INVOICE_SELLER_NAME`, `INVOICE_SELLER_GSTIN`, `INVOICE_SELLER_ADDRESS`, `INVOICE_SELLER_STATE` | Accountant to check the invoice format and the event place of supply |
| Browser push | `FCM_PROJECT_ID`, `FCM_CLIENT_EMAIL`, `FCM_PRIVATE_KEY` | Firebase project + service account |
| Admin login check (Turnstile) | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Cloudflare dashboard → Turnstile → Add site (hostname = admin app domain). Required in production |
| Creator code sign-ups | `PHONE_HASH_SECRET` | Set a real random secret (`.env.example` has a placeholder); never change it after launch |
| Links in push and email | `WEB_APP_URL` (https) | |
| Company data | Super admin, admin team, categories, pilot area, package prices, event price | Seed values are placeholders |

## 7. Code and docs housekeeping

- [ ] **Commit the branch.** 109 files are modified or untracked on `feat/packages-appointments`, including migrations `20261201184425_packages_appointments`, `20261201194602_videos_creators` and `20261203120000_package_limits`. The last commit is `52c3d3a`.
- [ ] **E5:** put the frontend (`addsapp_FE`) in git and push it.
- [ ] **CI** for both repos: typecheck, lint, unit tests, Playwright.
- [ ] **`docs/PROGRESS.md`:** last updated 27 Nov. Add packages, appointments, videos, the creator programme and the 4 Dec hardening.
- [ ] **`docs/AUDIT-FIXES-2026-12-02.md`:** N1 is done (2 queries per window, 10 s Valkey cache cleared on every change) but still says "Not started"; its open "N1 cache TTL" decision was settled at 10 s.
- [ ] **PRD:** the appointment IDs U-35 – U-37 and S-21 – S-23 are mentioned but have no rows in the requirement tables.
- [ ] **`docs/APPOINTMENTS-PLAN.md`:** out of date (the services/time-slot design). Delete it or mark it superseded.

## 7a. Admin app out of date with the backend (frontend, after the backend work)

Decided 6 Dec 2026: fix these once the backend items are done. `tsc` in `addsapp_FE/apps/admin` gives 44 errors, and `next build` stops on type errors, so **the admin app can't be built for production** until they are fixed.

- **Plans & limits** (`features/setup/setup-views.tsx`): still edits price and limits on plans. Rebuild it around the 10 packages (`PATCH /admin/packages/:code`); plans only have a name. Needed to set package prices (all ₹0 now).
- **Give a plan** (`features/money/grant-sheet.tsx`): still sends `kind` and `plan`; the API wants `package`.
- **Payments** (`features/money/money-views.tsx`): event payments have no shop (`shop` is null).
- **Shops** (`features/shops/shops-views.tsx`): the plan filter lacks `starter` ("5 posts").
- **Moderation** (`features/moderation/moderation-view.tsx`): report reasons for events and videos.
- **Test data** (`fixtures/admin.ts`): old shapes.
- **Approvals:** show `SUBSCRIPTION_CHANGED` and refresh the queue (B5).

## 8. After launch

- N2 step 3: "Cancel all upcoming tokens of this customer" on the token board.
- N5: keyset paging for the reel-request feed (the page cap is in place).
- S4 (absolute admin session lifetime), S5 (denylist for revoked sessions), S6 (upload orphans), S7 (security headers on the web apps).
- E2 (score in SQL, read replica), E3 and E4 (billing race and webhook order).
- P2: a global per-IP guard in the API with per-route overrides.
- Turnstile on OTP send and the other logins (admin login has it since 6 Dec); an email OTP ceiling.

## Suggested order

1. ~~Banners~~ (done 4 Dec).
2. ~~P4, P5, S1, S2, B5~~ (done 6 Dec; removing share counts done 6 Dec). P2: Cloudflare rules.
3. Admin app: handle `SUBSCRIPTION_CHANGED` on approve.
4. Commit the branch and update PROGRESS.md and the audit tracker.
5. Staging: ~~`infra/deploy`~~ (files done 6 Dec); on the servers: resources, NV1, PgBouncer flows, N7, load test.
6. ~~Image processing (P6)~~ (backend and web app done 7 Dec); `media:backfill` after deploy.
7. ~~B1–B4~~ (code done 7 Dec); one run in Razorpay test mode before it goes live.
