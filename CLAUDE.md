# CLAUDE.md — Adsapp

Instructions for Claude Code working in this repository. Read this first, then `docs/PRD.md` for the full spec.

## What we are building

Adsapp is a location-based local shop discovery and offers platform with three sides:

- **End users** — responsive web app (PWA) on phone, tablet and laptop. Browse nearby shops, offers, coupons and banners within a chosen radius (max 30 km) without logging in; OTP login only to follow, claim a coupon, order or report.
- **Shop owners** — dashboard inside the same web app (`/shop/*`). Register with phone + email OTP, publish the shop (live 1 hour later, no admin approval), add offer items, offers and coupons within plan limits, take orders, redeem coupons by QR or code, see insights charts.
- **Company admins** — separate admin app. Roles, highest first: `super_admin` (exactly one), `admin`, `manager`, `support`. Monitor shops, handle reports, manage plans, subscriptions and payments.

**Deadline:** web MVP live on **3 December 2026**. Build only **P0** requirements. P1/P2 (native apps, AI Offer Creative Studio, online order payment, reviews, Instagram Reels) are Phase 2 — do not build them unless asked.

Requirement IDs in the PRD: `U-xx` end user, `S-xx` shop owner, `A-xx` admin, `AI-xx` AI Studio (Phase 2). Reference them in commit messages and PR titles, e.g. `feat(coupons): atomic redeem [S-13]`.

## Repository layout

This repository is the **backend only**. The web app (`apps/web`) and admin panel (`apps/admin`) live in the frontend repository; rules below that mention them describe how they consume this API.

```
apps/
  api/      NestJS — REST API (src/main.ts) and worker (src/worker.ts), same codebase
    prisma/            schema/*.prisma (one file per domain), migrations/, seed.ts (config in prisma.config.ts)
    src/config/        zod env schema + ConfigModule
    src/infra/         prisma/, redis/ (Valkey client, token REDIS), queue/ (BullMQ root)
    src/health/        GET /health (db + valkey probes)
    src/modules/       domain modules go here
    src/generated/     Prisma client (generated, git-ignored)
packages/
  shared/   zod schemas, enums, plan defaults, error codes, types shared with the frontends
  config/   eslint, tsconfig, prettier presets
infra/
  docker/   api.Dockerfile + docker-compose.yml for local (PostGIS, Valkey, SeaweedFS S3, Mailpit)
  deploy/   staging/production compose files and Caddy config (not created yet)
docs/
  PRD.md    the product spec — source of truth for scope and rules
.claude/skills/   project skills (see "Skills" below; not created yet)
```

## Commands

```bash
cp .env.example .env
pnpm install
docker compose -f infra/docker/docker-compose.yml up -d   # or: pnpm infra:up
pnpm db:migrate        # prisma migrate dev
pnpm db:seed           # categories, pilot area, plans, demo shops
pnpm dev               # shared (watch) + API via turbo
pnpm --filter api dev  # API only (worker: pnpm --filter api dev:worker)
pnpm typecheck && pnpm lint && pnpm test   # run before saying a task is done
ADMIN_EMAIL=… ADMIN_PASSWORD=… pnpm admin:create   # the super admin only: create, or reset its password (add ADMIN_REPLACE=yes to hand over). Other admins are invited from the panel
```

Local host ports: API 4000, Postgres **5434**, Valkey **6380**, S3 (SeaweedFS) 9000, filer UI 8888, Mailpit SMTP 1025 / UI 8025. Postgres and Valkey use non-default host ports to avoid clashing with local installs.

If a script above does not exist yet, add it to the right `package.json` instead of inventing a different command.

## Stack (do not change without asking)

- TypeScript `strict` everywhere. pnpm workspaces + Turborepo. Node.js LTS (22+).
- **API:** NestJS, REST, OpenAPI via `@nestjs/swagger`. Validation with zod schemas from `packages/shared` (`nestjs-zod`).
- **Database:** PostgreSQL + PostGIS, Prisma ORM (v7: URL in `apps/api/prisma.config.ts`, `@prisma/adapter-pg` driver adapter, client generated to `src/generated/prisma` — import `PrismaClient` from there, not `@prisma/client`). Geography columns are `Unsupported("geography(Point,4326)")` and are queried with `$queryRaw` tagged templates only — never string-concatenated SQL.
- **Cache and queues:** Valkey (Redis protocol) via `ioredis`; background jobs with BullMQ.
- **Files:** DigitalOcean Spaces (S3 API, `@aws-sdk/client-s3`), pre-signed PUT uploads from the browser; SeaweedFS (S3 API) locally — MinIO images are no longer published on Docker Hub.
- **Auth:** SMS OTP (MSG91; until DLT approval codes are logged and test numbers in `OTP_TEST_PHONES` use `OTP_TEST_CODE`), email OTP (SMTP: Mailpit locally, SES/Brevo in production) and Sign in with Google for **end users only** — shop owners log in by phone or email OTP (ID token verified with `google-auth-library` against `GOOGLE_CLIENT_IDS`). Shop staff log in with a login ID + password the owner made (`/auth/staff/*`, argon2). JWT access token (15 min) + rotating refresh token in an httpOnly, Secure, SameSite=Lax cookie (`adsapp_rt` users and owners, `adsapp_staff_rt` staff, `adsapp_admin_rt` admins). Admins: email + password (argon2) + OTP.
- **Payments:** Razorpay Subscriptions (plans, Delivery add-on) and one-time payments (extra banner slots).
- **Push:** Firebase Cloud Messaging web push. **Maps:** Google Maps JavaScript API + Places, browser only.
- **Web:** Next.js App Router, Tailwind CSS, TanStack Query, react-hook-form + zod.
- **Tests:** Jest (api), Vitest + Testing Library (web, admin), Playwright (e2e).

## Domain rules — enforce on the server, never trust the client

1. **Radius search.** The browser sends `lat/lng` (current GPS, a typed place, a dropped pin, or one of the user's saved locations); the server never stores a guest's location. Allowed radii 1, 3, 5, 10, 20, 30 km; anything above 30 km → 400. Return only shops with status `live`, offers that are live and inside their validity window, active coupons and active banners, nearest first, 20 per page. Use `ST_DWithin` + `ST_Distance` on a GiST-indexed geography column. Cache by rounded location (~1 km) + radius + filters in Valkey for 60 s (`src/modules/browse`), so changes show within a minute. Premium "priority ranking" = Premium shops first inside each 1 km distance band. Feed `type=coupons` = offers with a claimable coupon, `type=offers` = offers without one.
2. **Shop owner sign-up.** Phone OTP is required (test numbers until DLT approval), then email OTP. **No Google sign-in for shop accounts** (owner or staff): `/auth/google` returns `OTP_LOGIN_REQUIRED` for them. Check that the phone/email is not already registered **before** sending an OTP; if it is, return `ALREADY_REGISTERED` so the UI shows "Log in instead". **Exception: an admin's phone/email** gets the normal "code sent" answer but no code (`OtpService.sendDecoy`, a warning is logged), so sign-up can't be used to find admin accounts; the profile contact change does the same instead of `EMAIL_IN_USE`/`PHONE_IN_USE`. One phone and one email per shop in the MVP. No admin approval step.
3. **Shop lifecycle.** The shop's pin comes from GPS or a map search in the wizard; `areaId` is assigned on the server from the pin (the active area whose circle contains it), never chosen by the owner. No registration documents (GSTIN, FSSAI) are collected. **Photos are optional** (shop-front photo, banner, gallery): publishing needs name, category, location, timings and WhatsApp only (`missingForPublish`). `setting_up → going_live → live`; `live ↔ paused`; any → `suspended`. "Publish my shop" sets `going_live` + `publishedAt` and enqueues a delayed job `shop.go-live` (delay `SHOP_GO_LIVE_DELAY_MINUTES`, default 60). The job sets `live` only if the status is still `going_live`. Edits during the wait never restart the timer. Wizard steps are `POST /shop` (basics) then `PUT /shop/{basics,location,photos,contact}`, then publish; the same endpoints edit the profile later (not while `suspended`). Images are uploaded with `POST /shop/uploads` (pre-signed PUT); a saved key must match `shops/<shopId>/<kind>/…`.
4. **Plans.** Limits are stored in the `Plan` table (admin-editable); defaults live in `packages/shared/src/plans.ts`:
   - Free — listing only: shop photo, banner image, map location, timings, contact. 0 offer items, 0 coupons, no orders, no offer banners, no staff logins.
   - Basic — 20 offer items, 3 coupons, Delivery add-on available, 1 staff login.
   - Premium — 80 offer items, coupons (limit TBD, ≥ 3), 3 offer banners in the area feed, priority ranking, Delivery add-on available, 1 staff login.
   - **Orders are home delivery only — no pickup — and only with the Delivery add-on.** `Shop.deliveryAddonUntil` (set only by billing — a payment or a super admin grant; no manual switch) makes it active; `Plan.deliveryAddonAllowed` says which plans can buy it. Delivery settings (`GET`/`PUT /shop/delivery`: on/off, delivery hours, time to deliver, radius ≤ 30 km, fee, minimum order, free delivery above) can only be saved while the add-on is active (`DELIVERY_ADDON_REQUIRED`); when it ends they are kept but paused. `ordersAccess(plan, shop)` / `shopTakesOrders` in `packages/shared/src/plans.ts` = add-on allowed + active + delivery on.
   - **Store items only for shops that take orders (S-06):** `shopTakesOrders(plan, shop)`. Otherwise `PlanLimitService.assertItemsAllowed` → `ITEMS_NEED_ORDERS { reason: plan | addon | delivery_off }` on add, edit, import, item-photo upload and linking items to an offer. Items of a shop that stops taking orders are kept, read-only, and hidden from the public shop page, offer pages and item search. Offers and coupons don't need items (`itemIds` is optional, also for free-item offers).
   - **Billing (S-04).** `Shop.planCode` and `Shop.deliveryAddonUntil` are derived from `Subscription` rows by `BillingSyncService.sync` (`src/modules/billing`) and set nowhere else. One row per Razorpay subscription; the Delivery add-on is its own subscription (`kind`). Rules in `billing-rules.ts`: a renewing subscription gives its plan to the paid month end + grace days (setting); a manual grant or one set to end gives exactly its period; the higher plan wins. Dropping to Free pauses live offers (`PLAN_LAPSED_REASON`) and disables staff; a paid plan again resumes both. Prices are excl. GST (`withGst`); each paid payment gets a consecutive GST invoice number per financial year. The worker's `billing.expire` job (every 15 min) ends lapsed plans; it only touches shops that have subscription rows.
   - Every create goes through `PlanLimitService.assertCanAdd(tx, shopId, resource)` (`src/modules/catalog/plan-limit.service.ts`, locks the shop row) → `PLAN_LIMIT_REACHED { resource, limit, plan }`. Resources: `offer` (offers need a paid plan), `offer_item` (visible items with an offer price at the same time; plain items are unlimited), `coupon` (coupons switched on, not expired, on offers not ended/removed). It runs again when an offer is published, a coupon is switched on, or an item becomes an offer item.
   - **Shop staff (S-18).** The owner is the shop admin. Staff are separate logins (role `staff`, row in `ShopStaff`), at most `Plan.maxStaff` per shop (Free 0, Basic 1, Premium 1). **A staff login is a shop-only account with no phone, email or Google id** (DB check `users_staff_no_contact_chk`): never look up, link or change a customer account when adding staff. `POST /shop/staff { name, username? }` creates a new account, the login ID `<username>@<shop slug>` and a temporary password returned once; `POST /auth/staff/login` answers `PASSWORD_CHANGE_REQUIRED` until the staff member sets their own (with consent). wrong passwords are counted per login ID **and IP** (10 lock that IP out of that login ID for 15 minutes, so a stranger can't lock the real person out; 100 from all IPs together lock the login ID; `STAFF_LOCKOUT`); unknown IDs get the same `INVALID_CREDENTIALS`. The owner's `POST /shop/staff/:id/reset-password` gives a new temporary password, unlocks and revokes sessions. Staff can't use customer routes (claim, wallet, `/me`, follow). Staff may manage items, offers and coupons, handle orders and redeem coupons — nothing else (`STAFF_PERMISSIONS` in `packages/shared/src/enums.ts`). Every shop-dashboard route uses `@ShopAccess(ShopPermission.X)` and takes the shop from `@CurrentShop()` — never a shop id from the URL or body. Removing staff deletes the `ShopStaff` row, marks the staff account `deleted` (its name stays on past redemptions and orders) and revokes its sessions. When the plan no longer allows them (downgrade to Free) staff are **disabled, not deleted** (`ShopStaff.disabledAt`, `STAFF_DISABLED`); `BillingSyncService` calls `applyStaffPlanLimit(tx, shopId)` whenever `Shop.planCode` changes, which disables the newest logins over the limit and re-enables them after an upgrade or renewal.
5. **Coupons.** One claim per user per coupon (unique constraint). Claiming increments `claimedCount` with a conditional update that fails at the limit or after expiry. Redeeming is one conditional `UPDATE … WHERE status = 'issued' AND shop matches`; zero rows → `ALREADY_REDEEMED` / `NOT_YOUR_COUPON`. Coupon terms are locked once the first claim exists (`Coupon.lockedAt`): the offer's discount, terms and dates and the coupon expiry can't change, and the coupon limit can only go up. Ending an offer or switching its coupon off stops new claims; coupons already claimed stay valid until they expire. Owners and staff can't claim their own shop's coupons. Codes are 8 characters from `COUPON_CODE_ALPHABET`; the QR carries `qrToken`.
6. **Orders.** Home delivery only, from shops that take orders (rule 4). One shop per cart; the address must be inside the shop's delivery radius, the order inside its delivery hours and above its minimum order. Allowed path: `placed → accepted → preparing → out_for_delivery → delivered`; `placed | accepted → rejected | cancelled`. Forward moves only; every change writes an `OrderStatusEvent`. Copy item name and price into `OrderItem`. MVP payment is cash on delivery only. Store money as integer paise.
7. **Follows and notifications.** Follow/unfollow change `Shop.followerCount` in the same transaction (`src/modules/profile/follows.service.ts`); a follower can mute a shop (`Follow.muted`), and `User.notifyOffers` switches offer notifications off entirely. The first publish of an offer (when it starts) and a coupon added to an announced offer enqueue `notify.followers` (`NotifierService.announceOffer`); the worker claims `Offer.notifiedAt` / `Coupon.notifiedAt` once, checks shop live + `Plan.notifyFollowers` + the daily cap (setting), then writes `Notification` rows and queues FCM push in batches of 500, resuming from its cursor on retry. Every other notification goes through `NotifierService.notify` after the change commits; it never throws.
8. **Reports.** Logged-in users only; one report per user per shop per 30 days. **Nothing pauses a shop automatically; only a manager or above pauses, suspends or restores it.** The 3rd distinct user with an open report alerts the managers (the shop stays live) and the moderation queue lists the most-reported shops first. Users with 3 dismissed reports in 90 days lose the report option (`User.canReport`). Pause, suspend and restore always go through `ShopStatusService.apply` (owner told, logged); dismissing reports changes nothing about the shop.
9. **Analytics.** Record `ShopEvent`s (visit, offer_view, coupon_click, item_click, follow, claim, redeem, order) with `EventsService.record` — a Valkey list the worker writes in batches every 10 s; never insert them in a request. Count visitors once per user/device per shop per day. A rollup job every 15 min fills `ShopDailyStats`; charts read only the rollup.
10. **Admin RBAC.** `@Roles(...)` + `RolesGuard` on every admin route, following the privilege matrix in PRD §3 (`admin` gets what `manager` gets unless the matrix says otherwise; money, settings and approvals are `super_admin` only). Every admin mutation writes an `ActivityLog` (who, what, before, after) via `logActivity(tx, …)` in the same transaction. "Request only" actions create an `ApprovalRequest` for the super admin.
    - **Admin hierarchy (A-02).** Exactly one active `super_admin` (partial unique index `users_one_active_super_admin`), created only by `pnpm admin:create` (`src/cli/super-admin.ts`); the API never creates, edits or disables it. In the panel (`/admin/accounts`) a role manages only the roles strictly below it — `canManageAdminRole` / `assignableAdminRoles` in `packages/shared/src/enums.ts`: super admin → admin, manager, support; admin → manager, support; manager → support; support → nobody. Nobody acts on themselves or a peer. Invitees get a one-time 48-hour link (`<ADMIN_APP_URL>/setup-password#token=…`, SHA-256 in Valkey) and set their own password; until then `passwordHash` is null and login answers `INVALID_CREDENTIALS`. Disabling sets `status = blocked`, revokes sessions and cancels open links.
11. **Money and webhooks.** Verify every Razorpay webhook signature (raw body), store the event ID, process idempotently (`SubscriptionEventsService` methods are safe to repeat). Never trust amounts sent by the client: Checkout results are verified by signature and read back from Razorpay. Refunds, extensions and cancellations by anyone but the super admin become approval requests (`ApprovalRequestsService`).
12. **OTP.** 6 digits, 5-minute TTL, stored hashed in Valkey, max 5 verify attempts per code (`src/modules/auth/otp/otp.service.ts`, limits in `OTP`). Per phone/email, across purposes: a wait before each resend (30 s, 1, 2, then 5 min; `resendIn` in every "code sent" response), max 3 sends per 10 minutes and 10 per day, and **10 wrong codes in 1 hour lock OTP for that phone/email** until the hour ends (`OTP_LOCKED { retryAfter }`; nothing is sent or checked). A correct code clears the count. All SMS codes together are capped per India day (`SMS_DAILY_LIMIT`): a Discord alert (`AlertService`, `DISCORD_ALERT_WEBHOOK_URL`) at 80% and at the ceiling, then SMS answers `SMS_UNAVAILABLE` until midnight while email OTP keeps working. Test phones skip all of these. Until DLT approval (`SMS_ENABLED=false`), log SMS OTPs in development and use email OTP in production.
13. **Privacy.** Shops see a customer's phone only on their own orders; support sees masked contacts. Never collect Aadhaar. Account deletion removes personal data (DPDP Act 2023): `POST /me/delete` (OTP to the user's own phone or email) deletes follows, creator videos, saved locations, push tokens, notifications and staff access, expires unused coupons, clears the address/phone copy and note on past orders, clears name/phone/email/Google id and keeps an anonymous `deleted` row so shops' counts stay right (`anonymizeUser`, also used by the admin's delete on request). Shop owners can't delete their account while the shop exists.
14. **Videos (U-24 – U-27, S-20, A-11a). Adsapp never hosts video files: no video uploads, only YouTube links.** Logged-in end users and owners (not staff) post **YouTube Shorts links only** in the MVP (Instagram Reels are Phase 2, U-28). The server extracts the 11-character video ID from `youtube.com/shorts/…`, `watch?v=…` or `youtu.be/…` links (no other hosts), checks it with YouTube oEmbed (no API key; query with the `watch?v=` form), and stores ID, title, thumbnail and channel name — never the oEmbed HTML; the web app builds the `youtube-nocookie.com/embed/<id>` iframe itself, loaded on tap. Each video has a location point (inside an active area, like shops) and an optional tag of a live shop. One post per YouTube video (unique `platform, external_id`), max 5 posts per user per day. **Shop videos (S-20):** the owner (not staff) adds a link from the dashboard; it is tagged to the shop (`by_shop`), placed at the shop's pin and limited by the plan (`PlanLimitService.assertCanAdd(…, 'shop_video')`, Free 0); a creator video tagged to the poster's own shop counts as a shop video. `GET /browse/videos` follows rule 1 (radius ≤ 30 km, nearest first, 20 per page, 60 s cache, only `live`). Reports from 3 different users set `hidden` until a moderator acts; a daily job marks videos YouTube no longer serves `unavailable`.

## Conventions

- **API modules:** `apps/api/src/modules/<domain>/` with `<domain>.module.ts`, `.controller.ts`, `.service.ts`, `<domain>.service.spec.ts`. Controllers stay thin; rules live in services; DB access through `PrismaService`.
- **Errors:** throw `AppError(ErrorCode.X, message, HttpStatus.Y, details?)` from `src/common/errors/app-error.ts`; the global `HttpErrorFilter` renders every error as `{ code, message, details? }`. Codes are listed in `packages/shared/src/errors.ts`; the web apps map codes to user-facing text.
- **Auth on routes:** the global `AuthGuard` requires a valid access token on **every** route by default. Mark browse endpoints `@Public()`, endpoints that personalise for logged-in users `@OptionalAuth()`, and restrict by role with `@Roles(...)` (re-checked against the DB). Get the caller with `@CurrentUser()`. All from `src/modules/auth/decorators.ts`.
- **Rate limits:** `RateLimitService.consume(key, limit, windowSeconds)` / `consumePerIp(...)` (Valkey fixed window) → `RATE_LIMITED` (429) with `retryAfter`.
- **API client:** web and admin call the API only through the typed client in `packages/shared/src/api`, generated from OpenAPI with `pnpm api:generate`. Regenerate after changing any endpoint.
- **API docs and headers:** `/docs` (Swagger) shows in development and test only (`DOCS_ENABLED=true` turns it on elsewhere); `helmet` sets security headers on every response.
- **Config:** read env vars only through `@nestjs/config` validated by a zod schema; every var appears in `.env.example`. No secrets in code or logs.
- **Time:** store `timestamptz` in UTC; display in Asia/Kolkata.
- **Uploads:** never stream files through the API. Issue a pre-signed URL; the worker creates WebP sizes; render images through `mediaUrl()` (CDN).
- **Web:** public shop and offer pages are server components (shareable, SEO); interactive parts are client components. Mobile-first Tailwind, works at 360 px, tap targets ≥ 44 px, loading/empty/error states on every screen.
- **Login gate:** browsing never requires login. Actions that do (follow, claim, order, report) call `requireLogin()`, which opens the OTP sheet and returns the user to the same screen.
- **Migrations:** never edit an applied migration; add a new one.
- **Tests:** every domain rule above has a unit test; P0 user flows have Playwright tests.
- Keep files focused (≈300 lines max); prefer small modules over clever abstractions.

## Ask before you

- Change the stack, add a dependency that overlaps an existing one, or add a new external service.
- Make a breaking change to an existing table or API response.
- Touch payments, webhooks, auth or RBAC beyond the task asked.
- Build anything marked P1/P2 in the PRD.

## Skills in this repo

- `prd-check` — map a task to PRD requirement IDs before building, and verify acceptance criteria after.
- `api-module` — add or change a NestJS module/endpoint the Adsapp way.
- `db-migration` — Prisma schema changes and PostGIS queries.
- `queue-job` — BullMQ jobs in the worker (delayed, batched, idempotent).
- `web-screen` — build a screen in `apps/web` or `apps/admin`.
- `deploy-digitalocean` — staging/production deploys and infrastructure on DigitalOcean.
