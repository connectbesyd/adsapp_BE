# Creator programme — build plan

29 November 2026 · for the Adsapp team (backend lead and the two frontend developers)

How we build the creator programme in [PRD.md](PRD.md) section 9a (CR-01 – CR-18) on the code we have today. The PRD says *what*; this says *how, in what order, and how long*. When the two disagree, the PRD wins.

## 1. Summary

| Item | Plan |
| --- | --- |
| Scope | CR-01 – CR-18 (CR-10, spending coins, is not decided and not in this plan) |
| Start | After the 10 December launch. The MVP videos (U-24 – U-27, S-20, A-11a) must be done first; they are on the launch list and not started yet |
| Stages | 1. Creators → 2. Sign-up codes, coins and ranking → 3. Reel requests. Each goes live on its own |
| Effort | About 14 backend days and 13 frontend days (split over two frontend developers): **about 3 weeks** of calendar time, with the backend as the bottleneck |
| Switches | Three super admin settings, all off at first: `creatorsEnabled`, `creatorCodesEnabled`, `reelRequestsEnabled`. Code ships hidden and each stage is switched on when ready |

## 2. Before we start

| Item | Needed before | Who |
| --- | --- | --- |
| MVP videos built: `CreatorVideo` model, post / edit / delete, Videos feed, shop videos with plan limit, reports and video moderation, daily YouTube re-check | Stage 1 | Backend + frontend (launch work) |
| Audit fix: correct client IP behind Cloudflare + Caddy (audit plan, "Client IP") | Stage 2 (the network alert reads `req.ip`) | Backend |
| Audit fix P1: feed cache can fill Valkey. The Videos feed must use the fixed cache pattern | Stage 1 (Videos feed) | Backend |
| Half-day test: does YouTube oEmbed return the channel as `@handle` in `author_url` for Shorts? If not, plan the YouTube Data API fallback (needs an API key, a new outside service: ask first) | Stage 1 | Backend |
| Creator terms (paid partnership, Adsapp not part of deals) and privacy policy text (screenshots, phone hash kept after deletion) | Stage 1 go-live; phone hash before Stage 2 go-live | Company / legal |
| Phone OTP live (WhatsApp approved, `WHATSAPP_ENABLED=true`): the coins need a phone verified by a WhatsApp code | Stage 2 go-live | Company (DLT) + backend |
| Settings values confirmed: minimum subscribers (1,000), 10 coins, 10 coins = ₹1, 7-day window, 30-day points window | Stage 1 (minimum) and Stage 2 (the rest) | Company |
| Legal note on coins with a rupee value (RBI prepaid instrument rules, tax) | Stage 2 go-live | Company / legal |

## 3. Design decisions

These follow the rules in `CLAUDE.md` and keep changes to auth, payments and existing tables small.

1. **A creator is a `CreatorProfile` row, not a role.** `User.role` stays `user`, so every customer route keeps working. A new `@CreatorAccess()` guard loads the active profile (like `@ShopAccess`) and `@CurrentCreator()` hands it to the controller; no profile, or a revoked one → `CREATOR_REQUIRED`.
2. **The sign-up code is applied after login, not inside it.** The login sheet and the `/c/<code>` page keep the code in the browser. After `POST /auth/otp/verify` or `/auth/google` succeeds, the web app calls `POST /me/creator-code`. The server decides whether the account may still use one (end user, at most 7 days old, none used yet). OTP and Google login code does not change, and the rule holds even if someone calls the API directly.
3. **The coins wait for a verified phone.** Any account can save a code (phone, email or Google sign-up), but the coins and the creator's point are added only when the account has a phone verified by SMS OTP. Until then the `CodeSignup` is `waiting_for_phone`, and `GET /me` returns `creatorBonusPending: { creatorName, coins }` so the web app can show "Add your phone number to get your 10 coins". Crediting happens in one place, `CodeSignupService.creditIfReady(tx, userId)`, called by `POST /me/creator-code` and by the profile's phone verification (contact change, U-18), so a later phone gives the coins without another step.
4. **The phone hash is an HMAC, not a plain hash.** An Indian mobile number has only 10 digits, so a plain SHA-256 can be reversed by trying every number. We use HMAC-SHA256 with a server secret (`PHONE_HASH_SECRET`, new env var). `CodeSignup.phoneHash` is unique, so "one bonus per phone number" is a database constraint, not a check that two requests can race past. If the phone already had a bonus, the sign-up becomes `refused`: no coins, no point, and the user is told.
5. **Coins have one writer.** `CoinLedgerService.credit/debit(tx, …)` adds a `CoinTransaction` row and changes `User.coinBalance` in the same transaction; a DB check keeps the balance ≥ 0. Nothing else touches the balance.
6. **Private files.** `StorageService` gets `presignPutPrivate` (no `public-read` ACL), `presignGet` (signed download, 5 minutes), `head` and `delete`. Screenshot keys are `private/creator-applications/<userId>/<uuid>.<ext>`; submit checks each key has the user's prefix and exists. The image resize pipeline must skip `private/` keys.
7. **Points are precomputed.** A worker job every 15 minutes writes `CreatorProfile.points`. The Videos feed reuses `feedScore` / `rankByScore` from `browse-ranking.ts`, with points in place of likes and boost 1. The "2 reels per creator per page" cap is applied while building the ranked list, before it is cached, so pages stay stable.
8. **Code generation** happens at approval (Stage 1), so codes exist before Stage 2 switches them on:
   - name part: first word of `User.name`, A–Z only, upper case, cut to 8 letters; under 3 letters → letters of the channel handle; the manager can override it (3–8 letters A–Z) on approve;
   - day letter: weekday of the approval in Asia/Kolkata;
   - number: a random free number from 10–99 for that name and letter; all taken → 100–999;
   - stored as `code` (`ADHI-25-W`) and `codeKey` (`ADHI25W`, unique). Users' input is normalised the same way (upper case, spaces and hyphens removed).
9. **Reel requests never touch public browse.** Only `@CreatorAccess()` routes read them; they are not in the browse cache, search, sitemap or share links. View and contact counters are counted once per creator per request per day (Valkey set), then incremented.
10. **Settings** go into `platformSettingsSchema` in `packages/shared/src/billing.ts` (one row per key, as today), so A-09 and the activity log work without new code.

## 4. Data changes

New Prisma file `apps/api/prisma/schema/creators.prisma`, plus small changes elsewhere. One migration per stage. Never edit an applied migration.

| Model | Stage | Columns and constraints |
| --- | --- | --- |
| `CreatorApplication` | 1 | userId, channelHandle, channelUrl, claimedSubscribers, screenshots (text[] of 1–3 private keys), verificationCode, areaId, categoryIds, bio, status (`pending`, `approved`, `rejected`, `withdrawn`), rejectReason, reviewedById, reviewedAt, screenshotsDeletedAt, createdAt. Partial unique index: one `pending` per user |
| `CreatorProfile` | 1 | userId (PK), channelHandle (unique while not null), channelUrl, bio, areaId, homeLocation (geography point), categoryIds, status (`active`, `revoked`, `blocked`, `deleted`), approvedById, approvedAt, points (int, default 0), pointsCountedAt |
| `CreatorCode` | 1 | id, creatorId, code, codeKey (unique), namePart, number, dayLetter, status (`active`, `off`, `replaced`), signupCount, createdAt. Partial unique index: one `active` or `off` code per creator |
| `CodeSignup` | 2 | id, codeId, creatorId, userId (unique, nullable after deletion), coins, phoneHash (unique, set when credited; kept after account deletion), signupIp, status (`waiting_for_phone`, `credited`, `refused`, `voided`), creditedAt, voidedById, voidReason, createdAt. Index (codeId, creditedAt), (creatorId, creditedAt) |
| `CoinTransaction` | 2 | id, userId, amount (+/−), reason (`signup_bonus`, `voided`, `admin_adjustment`), refId, balanceAfter, createdAt. Insert only |
| `ReelRequest` | 3 | id, shopId, title, details, creatorOffer, images (0–3 keys), categoryIds, endsAt, status (`open`, `closed`, `removed`), viewCount, contactTapCount, createdAt. `ended` is derived from `endsAt` (like events), no job flips it |
| `User` (changed) | 2 | + `coinBalance` int default 0, check ≥ 0 |
| `CreatorVideo` (changed; made in the MVP videos work) | 1 | + `creatorId` (null for shop videos), `paidPartnership` boolean |
| Enums (changed) | 1–3 | `NotificationType` + `creator_update`, `coins_update`; `ReportTargetType` + `reel_request` (has a shop, so `reports_shop_chk` holds) |

## 5. API

Shared zod schemas in `packages/shared/src/creators.ts`, `coins.ts` and `reel-requests.ts`; error codes in `errors.ts`; then `pnpm api:generate`.

New error codes: `CREATOR_REQUIRED`, `CREATOR_MIN_SUBSCRIBERS`, `CREATOR_REAPPLY_WAIT`, `CREATOR_BLOCKED`, `CHANNEL_ALREADY_CREATOR`, `VIDEO_NOT_FROM_CHANNEL`, `CODE_INVALID`, `CODE_ALREADY_USED`, `CODE_WINDOW_CLOSED`, `CODE_ENTRY_LOCKED`, `REEL_REQUEST_LIMIT`.

| Area | Endpoint | Who | IDs | Stage |
| --- | --- | --- | --- | --- |
| Apply | `GET /me/creator` — none, pending, approved (with profile and code), rejected (reason, `reapplyAt`), blocked | `user` | CR-01 | 1 |
| Apply | `POST /me/creator/uploads` — private pre-signed PUT for one screenshot | `user` | CR-01 | 1 |
| Apply | `POST /me/creator/application`, `DELETE /me/creator/application` (withdraw) | `user` | CR-01, CR-02 | 1 |
| Creator | `GET /creator/dashboard` — points, code, sign-ups today and in total, daily series for 7 / 30 / 90 days | creator | CR-03, CR-06 | 1 (code shown from Stage 2) |
| Creator | `PUT /creator/profile` — bio, home area, categories | creator | CR-03 | 1 |
| Reels | `POST /videos` (and edit / delete / mine) — creator check, channel match, paid partnership | creator, owner (S-20) | CR-05 | 1 |
| Public | `GET /creators/:id` — creator page | public | CR-04 | 1 |
| Public | `GET /browse/videos?sort=popular\|distance\|newest` | public | CR-11 | 2 (popular) |
| Public | `GET /c/:code` — `{ valid, creatorName, coins }` for the landing page; rate-limited per IP | public | CR-07 | 2 |
| Coins | `POST /me/creator-code { code }` — saves the code and credits it if the phone is verified; answers `{ status: credited \| waiting_for_phone, coins, creatorName }`. `GET /me` gets `canEnterCreatorCode` and `creatorBonusPending` | `user` | CR-07, CR-08 | 2 |
| Coins | `GET /me/coins` — balance, value in paise, history (paged), and the waiting bonus if any | `user` | CR-09 | 2 |
| Shop | `GET`/`POST /shop/reel-requests`, `PUT`/`DELETE /shop/reel-requests/:id`, `POST …/:id/close`, `POST /shop/reel-requests/uploads` — new `ShopPermission.REEL_REQUESTS`, not given to staff | owner | CR-12 | 3 |
| Creator | `GET /creator/reel-requests?lat&lng&radius&category&page`, `GET /creator/reel-requests/:id` (counts a view), `POST …/:id/contact { via: call \| whatsapp }` | creator | CR-13 | 3 |
| Reports | `POST /reports { targetType: 'reel_request' }` (existing endpoint; creators only for this type) | creator | CR-14 | 3 |
| Admin | `GET /admin/creators/applications?status`, `GET …/:id` (signed screenshot links, proposed code), `POST …/:id/approve { namePart? }`, `POST …/:id/reject { reason }` | manager+ | CR-15 | 1 |
| Admin | `GET /admin/creators`, `GET /admin/creators/:id`, `POST …/:id/revoke \| block \| restore { reason }` | manager+ | CR-16 | 1 |
| Admin | `POST /admin/creators/:id/code/off \| on \| replace { reason }` | manager+ | CR-06, CR-16 | 2 |
| Admin | `GET /admin/creator-codes/:id/signups`, `POST /admin/creator-codes/:id/signups/void { ids \| from, to; reason }` | manager+ | CR-17 | 2 |
| Admin | `GET /admin/overview` + coins held and their value | manager+ | CR-17 | 2 |
| Admin | `PATCH /admin/settings` + the creator settings and the three switches | super admin | CR-18 | 1–3 |
| Admin | Shop moderation queue (A-11) shows `reel_request` reports, with a "remove request" action | manager+ | CR-14 | 3 |

Every admin change writes `logActivity(tx, …)` in the same transaction and notifies the user through `NotifierService.notify` after commit.

### `POST /me/creator-code` in order

1. `creatorCodesEnabled` on, else `NOT_FOUND`. Caller role `user` and not blocked, else `FORBIDDEN`.
2. Wrong-code lock: Valkey counter per user, 10 wrong codes an hour → `CODE_ENTRY_LOCKED { retryAfter }`.
3. Account at most `codeSignupWindowDays` old → else `CODE_WINDOW_CLOSED`.
4. Normalise and look up the code: missing, `off`, `replaced`, or creator not `active` → `CODE_INVALID` (counts as a wrong code). The creator's own code → `FORBIDDEN`.
5. If the account already has a verified phone that has had a bonus (phone hash found) → `CODE_ALREADY_USED`, nothing saved.
6. In one transaction: insert `CodeSignup` as `waiting_for_phone` (unique `userId` → `CODE_ALREADY_USED`), then `creditIfReady`.
7. `creditIfReady(tx, userId)`: if the account has a verified phone, lock the `CodeSignup` row, set `phoneHash` (unique; conflict → `refused`), `CoinLedgerService.credit`, `signupCount + 1`, status `credited`. With no verified phone it does nothing, and the answer is `waiting_for_phone`.
8. After commit: `coins_update` notification ("You got 10 coins from ADHI" or "Add your phone number to get your 10 coins").

The profile's phone verification calls `creditIfReady` in the same transaction that saves the phone, so an email or Google account gets its coins the moment it verifies a phone. There is no deadline for that step; only entering the code has the 7-day window.

## 6. Worker jobs

| Job | When | What |
| --- | --- | --- |
| `creators.points` | Every 15 min | One SQL update: points = `credited` `CodeSignup` rows per creator, counted by `creditedAt`, in the last N days. Then spike checks: a code over 50 sign-ups today, over 5× its 30-day daily average, or over 5 sign-ups from one IP today → manager bell (`system`, like `ReportsService.alert`) and Discord (`AlertService`), at most once per code per day |
| Maintenance nightly (existing, 03:00 IST) | Daily | Delete screenshots 30 days after a decision (`StorageService.delete`, then set `screenshotsDeletedAt`) |
| Videos re-check (from the MVP) | Daily | Unchanged |

`anonymizeUser` (account deletion) is extended to:
- delete applications and queue their screenshots for deletion;
- set the profile to `deleted`, clear the channel and switch the code `off`;
- delete coin transactions and set the balance to 0;
- clear `CodeSignup.userId`, keeping the row and its phone hash.

## 7. Frontend screens

Same rules as the frontend PRD: forms use the shared zod schemas; server errors show on the field; buttons follow server flags, never local checks; Playwright tests run against the real API.

| App | Route / place | What | Stage |
| --- | --- | --- | --- |
| Web | `/profile/creator` | Become a creator: form with 1–3 screenshot uploads, verification code to copy, status card (pending, rejected with reason and re-apply date, approved → link to dashboard) | 1 |
| Web | `/creator` | Creator dashboard tabs: My reels, My code, Points, Reel requests, Profile. My code and Reel requests stay hidden until their switch is on (server flag) | 1–3 |
| Web | `/creators/[id]` | Creator page: bio, categories, live reels | 1 |
| Web | Videos tab and cards | Creator badge, Paid partnership label, "Post a video" only when the server says the user may post; Popular sort default | 1–2 |
| Web | `/c/[code]` | Landing: creator's name and "Sign up to get 10 coins"; keeps the code and opens the login sheet | 2 |
| Web | Login sheet (`features/auth/login-flow.tsx`) | Optional "Creator code" field; after login, if a code is waiting, calls `POST /me/creator-code` and shows the result: "You got 10 coins from ADHI", or for email and Google accounts "Add your phone number to get your 10 coins" with an Add phone button. `CODE_WINDOW_CLOSED` → "Creator codes are only for new accounts" | 2 |
| Web | `/profile/coins`, the profile, and a profile entry "Enter a creator code" (only while `canEnterCreatorCode`) | Balance, rupee value, history, "ways to use coins are coming soon". While `creatorBonusPending` is set: a banner "Add your phone number to get your 10 coins" on the Coins page and the profile, opening the phone verification (U-18) | 2 |
| Web | `/shop/reel-requests` | Owner only: list, create / edit form with photos, close, views and contact taps | 3 |
| Admin | `/creators/applications` and detail | Queue (oldest first), screenshot viewer, checklist (subscriber count, verification code in the description), code preview with editable name part, approve / reject | 1 |
| Admin | `/creators` and detail | Directory, revoke / block / restore; code off / on / replace; sign-ups list with void | 1–2 |
| Admin | Overview, settings, moderation | Coins held tile; creator settings and switches; reel request reports in the shop queue | 2–3 |

## 8. Stages, tasks and estimates

Estimates are working days for one developer, tests included. "FE web" and "FE admin" can run in parallel on the two frontend developers.

### Stage 1 — Creators (CR-01 – CR-05, CR-15, CR-16)

| Task | BE | FE web | FE admin |
| --- | --- | --- | --- |
| Schema and migration (application, profile, code; notification type; switches and settings) | 0.5 | | |
| Storage: private upload, signed download, head, delete; resize pipeline skips `private/` | 0.5 | | |
| Applications API with CR-01 / CR-02 rules | 1 | | |
| Review API: queue, detail with signed links, approve (makes the code), reject | 1 | | |
| Code generation and its tests | 0.5 | | |
| `@CreatorAccess()`, dashboard and profile API, creators-only posting, channel match, paid partnership | 1 | | |
| Creators directory: revoke, block, restore | 0.5 | | |
| Account deletion and screenshot cleanup | 0.5 | | |
| Become a creator form and status | | 1 | |
| Creator dashboard: shell, My reels, Profile | | 1 | |
| Creator page, badge and label on Videos | | 0.5 | |
| Applications queue and detail | | | 1.5 |
| Creators directory and actions | | | 1 |
| Playwright: apply → approve → creator posts → wrong-channel video refused | | 0.5 | |
| **Total** | **5.5** | **3** | **2.5** |

### Stage 2 — Sign-up codes, coins and ranking (CR-06 – CR-09, CR-11, CR-17, CR-18)

| Task | BE | FE web | FE admin |
| --- | --- | --- | --- |
| Schema: `CodeSignup`, `CoinTransaction`, `User.coinBalance` with check | 0.5 | | |
| HMAC phone hash, `creditIfReady`, hook in the profile's phone verification, and their tests | 0.5 | | |
| `POST /me/creator-code` with every rule, `CoinLedgerService` | 1.5 | | |
| `GET /c/:code`, `canEnterCreatorCode`, `GET /me/coins` | 0.5 | | |
| Points job and spike / network alerts | 1 | | |
| Popular order for reels with the per-creator cap, cached | 0.75 | | |
| Admin: sign-ups, void (coins back, recount), code off / on / replace, overview coins, settings | 1 | | |
| Login sheet code field, waiting code, `/c/[code]` landing | | 1 | |
| Coins page, profile entry, "Add your phone number" banner | | 0.75 | |
| My code tab, Points chart, Popular sort | | 1 | |
| Sign-ups list and void, code actions, settings section, overview tile | | | 1.5 |
| Playwright: link → phone sign-up → 10 coins; email sign-up → banner → add phone → 10 coins; same phone on a second account refused; old account refused; void takes coins back | | 0.5 | |
| **Total** | **5.75** | **3.25** | **1.5** |

### Stage 3 — Reel requests (CR-12 – CR-14)

| Task | BE | FE web | FE admin |
| --- | --- | --- | --- |
| Schema, owner-only shop permission, uploads | 0.5 | | |
| Shop CRUD with limits (3 open, 30 days), stats | 1 | | |
| Creators' list (radius query, category filter), view and contact counters | 0.75 | | |
| Reports target and moderation action | 0.5 | | |
| Tests (visibility only for creators, limits, staff refused) | 0.25 | | |
| Shop dashboard: list, form, stats | | 1.5 | |
| Creator dashboard: Reel requests tab, detail, Call / WhatsApp, report | | 1 | |
| Moderation queue: reel request reports | | | 0.5 |
| **Total** | **3** | **2.5** | **0.5** |

**All stages:** backend about 14 days, frontend about 13 days (8¾ web + 4½ admin, split over two people). The backend sets the pace: **about 3 weeks**.

### Example calendar

If the backend lead starts on Monday 14 December and pilot fixes take about a fifth of the time:

| Dates | Work |
| --- | --- |
| 14 – 18 Dec | Stage 1 backend; frontend builds screens against shared fixtures, then connects |
| 21 – 31 Dec (25 Dec off) | Stage 1 goes live; Stage 2 backend and frontend |
| 4 – 7 Jan | Stage 3; Stage 2 goes live once legal has signed off on coins |
| 8 Jan | Stage 3 goes live; buffer |

Pilot support (10 – 24 Dec) and the mobile app (Phase 2a, from mid-December) compete for the same people. If the mobile app starts at the same time, expect 4–5 weeks instead of 3.

## 9. Tests

**Unit tests (Jest), one per rule:**
- application rules: minimum subscribers, one pending, re-apply wait, blocked, channel used by another creator;
- code generation: name part rules, number range and fallback to 3 digits, day letter in IST, uniqueness, normalised input;
- creators-only posting and channel match; revoked creators can't post and their reels leave the feed;
- `POST /me/creator-code`: window, role, own code, invalid, lock after 10 wrong codes, one per account, email or Google account waits for a phone, crediting on phone verification, a phone that already had a bonus → `refused`, two parallel requests give coins once;
- coin ledger: balance never below 0, void reverses and recounts;
- ranking: score, ties, cap of 2 per creator per page, shop videos with 0 points;
- reel requests: only creators can read them, staff can't post, 3-open and 30-day limits, ended requests hidden.

**Playwright (against the local API):** the three flows listed under the stages.

**By hand on staging:**
- private screenshots can't be opened by URL without a signature;
- signed links expire after 5 minutes;
- oEmbed channel match on real Shorts;
- network alerts show the real client IP behind Cloudflare.

## 10. Going live

1. Deploy each stage with its switch off. Turn it on in staging, run the flows, then turn it on in production.
2. **Stage 1 on:** posting becomes creators-only (U-25). Tell users who posted videos before that their videos stay up and they can apply. Approve a first group of local creators before announcing.
3. **Stage 2 on:** only after the legal notes on coins and the phone hash, and once phone OTP (WhatsApp) is live. Creators approved in Stage 1 already have codes, so they can share them on day one. Managers check spike alerts daily for the first two weeks.
4. **Stage 3 on:** announce to shops in the dashboard.
5. Each stage can be switched off again without a deploy if something goes wrong. Data stays; codes stop working while the switch is off.

## 11. Docs to update while building

- `CLAUDE.md`: a new domain rule (17) for creators, codes and coins, plus the new error codes.
- `docs/PROGRESS.md`: a row per stage.
- Frontend PRD §5 (screens) and §6 (errors): the new routes and error texts.
- PRD §15: close the open questions as the company answers them.
