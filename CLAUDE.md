# CLAUDE.md — Adsapp

Instructions for Claude Code working in this repository. Read this first, then `docs/PRD.md` for the full spec.

## What we are building

Adsapp is a location-based local shop discovery and offers platform with three sides:

- **End users** — responsive web app (PWA) on phone, tablet and laptop. Browse nearby shops, offers, coupons and banners within a chosen radius (max 30 km) without logging in; OTP login only to follow, claim a coupon, order or report.
- **Shop owners** — dashboard inside the same web app (`/shop/*`). Register with phone + email OTP, publish the shop (live 1 hour later, no admin approval), add offer items, offers and coupons within plan limits, take orders, redeem coupons by QR or code, see insights charts.
- **Company admins** — separate admin app. Roles: `super_admin`, `manager`, `support`. Monitor shops, handle reports, manage plans, subscriptions and payments.

**Deadline:** web MVP live on **3 December 2026**. Build only **P0** requirements. P1/P2 (native apps, AI Offer Creative Studio, online order payment, reviews, video offers) are Phase 2 — do not build them unless asked.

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
ADMIN_EMAIL=… ADMIN_PASSWORD=… pnpm admin:create   # create/reset an admin (A-01 login needs password + email OTP)
```

Local host ports: API 4000, Postgres **5434**, Valkey **6380**, S3 (SeaweedFS) 9000, filer UI 8888, Mailpit SMTP 1025 / UI 8025. Postgres and Valkey use non-default host ports to avoid clashing with local installs.

If a script above does not exist yet, add it to the right `package.json` instead of inventing a different command.

## Stack (do not change without asking)

- TypeScript `strict` everywhere. pnpm workspaces + Turborepo. Node.js LTS (22+).
- **API:** NestJS, REST, OpenAPI via `@nestjs/swagger`. Validation with zod schemas from `packages/shared` (`nestjs-zod`).
- **Database:** PostgreSQL + PostGIS, Prisma ORM (v7: URL in `apps/api/prisma.config.ts`, `@prisma/adapter-pg` driver adapter, client generated to `src/generated/prisma` — import `PrismaClient` from there, not `@prisma/client`). Geography columns are `Unsupported("geography(Point,4326)")` and are queried with `$queryRaw` tagged templates only — never string-concatenated SQL.
- **Cache and queues:** Valkey (Redis protocol) via `ioredis`; background jobs with BullMQ.
- **Files:** DigitalOcean Spaces (S3 API, `@aws-sdk/client-s3`), pre-signed PUT uploads from the browser; SeaweedFS (S3 API) locally — MinIO images are no longer published on Docker Hub.
- **Auth:** SMS OTP (MSG91; until DLT approval codes are logged and test numbers in `OTP_TEST_PHONES` use `OTP_TEST_CODE`), email OTP (SMTP: Mailpit locally, SES/Brevo in production) and Sign in with Google for **end users only** — shop owners and staff log in by phone or email OTP (ID token verified with `google-auth-library` against `GOOGLE_CLIENT_IDS`). JWT access token (15 min) + rotating refresh token in an httpOnly, Secure, SameSite=Lax cookie. Admins: email + password (argon2) + OTP.
- **Payments:** Razorpay Subscriptions (plans, Delivery add-on) and one-time payments (extra banner slots).
- **Push:** Firebase Cloud Messaging web push. **Maps:** Google Maps JavaScript API + Places, browser only.
- **Web:** Next.js App Router, Tailwind CSS, TanStack Query, react-hook-form + zod.
- **Tests:** Jest (api), Vitest + Testing Library (web, admin), Playwright (e2e).

## Domain rules — enforce on the server, never trust the client

1. **Radius search.** The browser sends `lat/lng` (current GPS, a typed place, a dropped pin, or one of the user's saved locations); the server never stores a guest's location. Allowed radii 1, 3, 5, 10, 20, 30 km; anything above 30 km → 400. Return only shops with status `live`, offers that are live and inside their validity window, active coupons and active banners, nearest first, 20 per page. Use `ST_DWithin` + `ST_Distance` on a GiST-indexed geography column. Cache by rounded location (~1 km) + radius + filters in Valkey for 60 s.
2. **Shop owner sign-up.** Phone OTP is required (test numbers until DLT approval), then email OTP. **No Google sign-in for shop accounts** (owner or staff): `/auth/google` returns `OTP_LOGIN_REQUIRED` for them. Check that the phone/email is not already registered **before** sending an OTP; if it is, return `ALREADY_REGISTERED` so the UI shows "Log in instead". One phone and one email per shop in the MVP. No admin approval step.
3. **Shop lifecycle.** The shop's pin comes from GPS or a map search in the wizard; `areaId` is assigned on the server from the pin (the active area whose circle contains it), never chosen by the owner. No registration documents (GSTIN, FSSAI) are collected. `setting_up → going_live → live`; `live ↔ paused`; any → `suspended`. "Publish my shop" sets `going_live` + `publishedAt` and enqueues a delayed job `shop.go-live` (delay `SHOP_GO_LIVE_DELAY_MINUTES`, default 60). The job sets `live` only if the status is still `going_live`. Edits during the wait never restart the timer. Wizard steps are `POST /shop` (basics) then `PUT /shop/{basics,location,photos,contact,orders}`; the same endpoints edit the profile later (not while `suspended`). Images are uploaded with `POST /shop/uploads` (pre-signed PUT); a saved key must match `shops/<shopId>/<kind>/…`.
4. **Plans.** Limits are stored in the `Plan` table (admin-editable); defaults live in `packages/shared/src/plans.ts`:
   - Free — listing only: shop photo, banner image, map location, timings, contact. 0 offer items, 0 coupons, no orders, no offer banners, no staff logins.
   - Basic — 20 offer items, 3 coupons, pickup orders, Delivery add-on available, 1 staff login.
   - Premium — 80 offer items, coupons (limit TBD, ≥ 3), 3 offer banners in the area feed, priority ranking, Delivery add-on available, 1 staff login.
   - Home delivery works only while the Delivery add-on is active.
   - Every create goes through `PlanLimitService.assertCanAdd(shopId, resource)` → `PLAN_LIMIT_REACHED` with an upgrade hint.
   - **Shop staff (S-18).** The owner is the shop admin. Staff are separate logins (role `staff`, row in `ShopStaff`), at most `Plan.maxStaff` per shop (Free 0, Basic 1, Premium 1). Staff may manage items, offers and coupons, handle orders and redeem coupons — nothing else (`STAFF_PERMISSIONS` in `packages/shared/src/enums.ts`). Every shop-dashboard route uses `@ShopAccess(ShopPermission.X)` and takes the shop from `@CurrentShop()` — never a shop id from the URL or body. Removing staff deletes the row, sets the role back to `user` and revokes their sessions. When the plan no longer allows them (downgrade to Free) staff are **disabled, not deleted** (`ShopStaff.disabledAt`, `STAFF_DISABLED`); the billing module must call `StaffService.applyPlanLimit(shopId)` whenever `Shop.planCode` changes, which disables the newest logins over the limit and re-enables them after an upgrade or renewal.
5. **Coupons.** One claim per user per coupon (unique constraint). Claiming increments `claimedCount` with a conditional update that fails at the limit or after expiry. Redeeming is one conditional `UPDATE … WHERE status = 'issued' AND shop matches`; zero rows → `ALREADY_REDEEMED` / `NOT_YOUR_COUPON`. Coupon terms are locked once the first claim exists.
6. **Orders.** One shop per cart. Allowed path: `placed → accepted → preparing → ready_for_pickup | out_for_delivery → picked_up | delivered`; `placed | accepted → rejected | cancelled`. Forward moves only; every change writes an `OrderStatusEvent`. Copy item name and price into `OrderItem`. MVP payment is on delivery or at the shop only. Store money as integer paise.
7. **Follows and notifications.** Publishing an offer or coupon enqueues `notify.followers`: in-app `Notification` rows + FCM push, in batches of 500, capped per shop per day.
8. **Reports.** Logged-in users only; one report per user per shop per 30 days. Open reports from 3 distinct users auto-pause the shop and alert managers. Users with repeated dismissed reports lose the report option.
9. **Analytics.** Write `ShopEvent` (visit, coupon_click, item_click, follow, claim, redeem, order) through the queue in batches. Count visitors once per user/device per shop per day. A rollup job every 15 min fills `ShopDailyStats`; charts read only the rollup.
10. **Admin RBAC.** `@Roles(...)` + `RolesGuard` on every admin route, following the privilege matrix in PRD §3. Every admin mutation writes an `ActivityLog` (who, what, before, after). "Request only" actions create an `ApprovalRequest` for a super admin.
11. **Money and webhooks.** Verify every Razorpay webhook signature, store the event ID, process idempotently. Never trust amounts sent by the client.
12. **OTP.** 6 digits, 5-minute TTL, stored hashed in Valkey, max 3 sends per identifier per 10 minutes, max 5 verify attempts. Until DLT approval (`SMS_ENABLED=false`), log SMS OTPs in development and use email OTP in production.
13. **Privacy.** Shops see a customer's phone only on their own orders; support sees masked contacts. Never collect Aadhaar. Account deletion removes personal data (DPDP Act 2023).

## Conventions

- **API modules:** `apps/api/src/modules/<domain>/` with `<domain>.module.ts`, `.controller.ts`, `.service.ts`, `<domain>.service.spec.ts`. Controllers stay thin; rules live in services; DB access through `PrismaService`.
- **Errors:** throw `AppError(ErrorCode.X, message, HttpStatus.Y, details?)` from `src/common/errors/app-error.ts`; the global `HttpErrorFilter` renders every error as `{ code, message, details? }`. Codes are listed in `packages/shared/src/errors.ts`; the web apps map codes to user-facing text.
- **Auth on routes:** the global `AuthGuard` requires a valid access token on **every** route by default. Mark browse endpoints `@Public()`, endpoints that personalise for logged-in users `@OptionalAuth()`, and restrict by role with `@Roles(...)` (re-checked against the DB). Get the caller with `@CurrentUser()`. All from `src/modules/auth/decorators.ts`.
- **Rate limits:** `RateLimitService.consume(key, limit, windowSeconds)` / `consumePerIp(...)` (Valkey fixed window) → `RATE_LIMITED` (429) with `retryAfter`.
- **API client:** web and admin call the API only through the typed client in `packages/shared/src/api`, generated from OpenAPI with `pnpm api:generate`. Regenerate after changing any endpoint.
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
