# Adsapp

Local shop discovery and offers platform. End users find nearby shops, offers, coupons and banners within a radius of up to 30 km, follow shops, order and redeem coupons in store. Shop owners register themselves, publish offers and coupons, take orders and track followers, visitors and buyers. Company admins run the platform.

- **Spec:** [`docs/PRD.md`](docs/PRD.md) (PRD v1.1)
- **Working with Claude Code:** [`CLAUDE.md`](CLAUDE.md) and the skills in [`.claude/skills/`](.claude/skills)
- **MVP:** responsive web app + shop owner dashboard + admin panel, live **10 December 2026**
- **Phase 2:** Android/iOS app, AI Offer Creative Studio, online order payment, reviews, video offers

## Architecture

```
Browsers (PWA) ──► Cloudflare ──► App server(s): Next.js web + admin, NestJS API
                                        │
                     Worker (BullMQ) ───┤
                                        ▼
             PostgreSQL + PostGIS · Valkey (cache, queues) · Spaces + CDN
             ── all in DigitalOcean BLR1, private VPC

Outside services: Razorpay · WhatsApp Cloud API (phone OTP, order alerts) · transactional email · Firebase FCM · Google Maps
```

App servers are stateless, so the platform scales by adding servers behind a load balancer and resizing the managed database. Details: PRD §12–13.

## Repository layout

This repository is the **backend**. The Next.js web app (end users + shop dashboard) and the admin panel live in the frontend repository.

| Path              | What it is                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`        | NestJS — REST API (`src/main.ts`) and background worker (`src/worker.ts`); Prisma schema and migrations in `apps/api/prisma` |
| `packages/shared` | zod schemas, enums, plan defaults, error codes                                                                               |
| `packages/config` | eslint, tsconfig and prettier presets                                                                                        |
| `infra/docker`    | `api.Dockerfile` (one image for API and worker) and local `docker-compose.yml`                                               |
| `infra/deploy`    | staging and production compose files, Caddy config (to be added)                                                             |
| `docs`            | PRD and other project documents                                                                                              |

## Prerequisites

- Node.js LTS (22 or newer) and pnpm (`corepack enable`)
- Docker with Compose
- Accounts for production only: DigitalOcean, Cloudflare, Razorpay, Meta WhatsApp Business (verified business, approved templates), email provider, Google Maps Platform, Firebase

## Getting started

```bash
git clone <repo-url> adsapp-backend && cd adsapp-backend
cp .env.example .env                                       # local defaults work as-is
corepack enable && pnpm install
docker compose -f infra/docker/docker-compose.yml up -d   # PostGIS, Valkey, SeaweedFS (S3), Mailpit
pnpm db:migrate
pnpm db:seed
pnpm dev                                                   # API on :4001 (worker: pnpm --filter api dev:worker)
curl localhost:4001/health                                 # {"status":"ok","db":"up","valkey":"up"}
```

| Service                                   | Local URL / port                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| API + OpenAPI docs                        | http://localhost:4001, http://localhost:4001/docs (JSON: `/docs-json`) |
| PostgreSQL + PostGIS                      | `localhost:5434` (user/pass/db `adsapp`)                               |
| Valkey                                    | `localhost:6380`                                                       |
| S3 API (SeaweedFS, bucket `adsapp-media`) | http://localhost:9000 — browse files at http://localhost:8888          |
| Mailpit (email OTPs)                      | SMTP `localhost:1025`, UI http://localhost:8025                        |

Postgres and Valkey use non-default host ports so they don't clash with local installs. MinIO images are no longer published on Docker Hub, so SeaweedFS provides the local S3 API (production uses DigitalOcean Spaces). The frontends run on :3100 (web) and :3101 (admin) and are allowed by `CORS_ORIGINS`.

To run the production image locally against these services: `COMPOSE_PROFILES=app docker compose -f infra/docker/docker-compose.yml up -d --build`.

In development, phone OTPs (sent by WhatsApp in production) are written to the API log (`WHATSAPP_ENABLED=false`) and email OTPs land in Mailpit. Seed data creates a super admin, a pilot area, categories, the three plans and demo shops; credentials are printed by `pnpm db:seed`.

To create (or reset) an admin account yourself:

```bash
ADMIN_EMAIL=you@adsapp.local ADMIN_PASSWORD='at-least-12-chars' pnpm admin:create   # ADMIN_ROLE=manager|support, default super_admin
```

In the production image the same variables work with `node dist/cli/create-admin.js`.

## Login (for the frontends)

Full request/response schemas are in Swagger at `/docs`. Every error is `{ code, message, details? }` (codes in `packages/shared/src/errors.ts`).

| Who                       | Flow                                                                                                                                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| End user (U-11)           | `POST /auth/otp/send` `{channel:'whatsapp',phone}` or `{channel:'email',email}` → `POST /auth/otp/verify` (+ `code`, `consent:true`). Or **Continue with Google**: `POST /auth/google` `{idToken, consent:true}`. Creates the account on first login.                                                          |
| Shop owner sign-up (S-01) | `POST /auth/owner/signup/phone` → `/phone/verify` (returns `signupToken`), then **either** `/google` `{signupToken, idToken, consent:true}` **or** `/email` → `/email/verify`. `ALREADY_REGISTERED` (409) before any OTP means "Log in instead". Owners log in later with phone OTP, email OTP or Google. |
| Admin (A-01)              | `POST /auth/admin/login` `{email,password}` (emails an OTP, returns `challengeId`) → `POST /auth/admin/login/verify`.                                                                                                                                                                                     |

- **Google:** render Google Identity Services' "Sign in with Google" button with the web client ID, and send its `credential` (an ID token) as `idToken`. The API accepts tokens for the client IDs in `GOOGLE_CLIENT_IDS`; when that's empty, Google endpoints return `GOOGLE_UNAVAILABLE`.
- **Testing phone login:** phone codes go by WhatsApp, which is off until Meta approves the templates (`WHATSAPP_ENABLED=false`). Numbers listed in `OTP_TEST_PHONES` (default `9000000001`–`9000000003`) accept `OTP_TEST_CODE` (default `123456`) with no send limit. Other numbers get a random code, written to the API log. Neither works in production.
- Login responses return `{ accessToken, expiresIn, user, isNewUser }`. Send `Authorization: Bearer <accessToken>`; it lasts 15 minutes.
- The refresh token is an httpOnly cookie (`adsapp_rt`; admin: `adsapp_admin_rt`), so call the API with `credentials: 'include'`.
- On app start and after a `TOKEN_EXPIRED` (401), call `POST /auth/refresh` (admin: `/auth/admin/refresh`) once and retry. `SESSION_EXPIRED` means show the login screen. Run only one refresh at a time per tab; a second refresh within 15 s is tolerated.
- Admin sessions end after 30 minutes without a refresh. Refresh only on real user activity, not on a timer, or idle logout never happens.
- `POST /auth/logout` (admin: `/auth/admin/logout`) ends the session; `GET /auth/me` returns the current user.

## Scripts

| Command                             | What it does                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm dev`                          | Run the API (and `packages/shared` build) in watch mode; worker: `pnpm --filter api dev:worker` |
| `pnpm build`                        | Build every app                                                                                 |
| `pnpm typecheck`                    | TypeScript check across the monorepo                                                            |
| `pnpm lint`                         | ESLint + Prettier check                                                                         |
| `pnpm test`                         | Unit tests (Jest)                                                                               |
| `pnpm db:migrate`                   | Create/apply Prisma migrations (development)                                                    |
| `pnpm db:deploy`                    | Apply migrations (staging/production)                                                           |
| `pnpm db:seed`                      | Seed reference and demo data                                                                    |
| `pnpm db:reset`                     | Drop, re-migrate and re-seed the **local** database                                             |
| `pnpm db:generate`                  | Regenerate the Prisma client (also runs on `pnpm install`)                                      |
| `pnpm admin:create`                 | Create or reset an admin account (see above)                                                    |
| `pnpm infra:up` / `pnpm infra:down` | Start / stop the local Docker services                                                          |

## Environments

| Environment | Where                                                                                                   | Deploys                           |
| ----------- | ------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Local       | Docker Compose on your machine                                                                          | —                                 |
| Staging     | `staging.adsapp.in`, one Droplet with its own Postgres and Valkey containers                            | Automatically on merge to `main`  |
| Production  | `adsapp.in`, `admin.adsapp.in`, `api.adsapp.in` on DigitalOcean BLR1 with managed PostgreSQL and Valkey | Manual approval in GitHub Actions |

Deploy steps and infrastructure setup: PRD §13 and the `deploy-digitalocean` skill.

## Working rules

- Branch from `main`; one feature per pull request; at least one review.
- Commit messages follow Conventional Commits and cite PRD IDs: `feat(orders): status timeline [S-12]`.
- `pnpm typecheck && pnpm lint && pnpm test` must pass before merge.
- No secrets in the repo. Every environment variable is listed in `.env.example`.
- MVP scope is frozen; anything new goes to Phase 2 unless the client signs off.

## Key business rules (summary)

- Radius 1–30 km; only live shops and live offers appear.
- Shop owners verify both phone and email by OTP; already-registered numbers or emails are stopped before an OTP is sent.
- A published shop goes live automatically after 1 hour — no admin approval.
- Plans: Free = listing; Basic = 20 live offer posts (1–3 photos each), 3 coupons; Premium = 80 live offer posts, 3 offer banners, priority ranking. Orders are home delivery only, through the paid Delivery add-on, which any plan can buy (Free included) and which is separate from the plan.
- Coupons are one per user and redeemed only by the shop, by QR or code.
- Reports from 3 different users alert the managers; only a manager or above pauses a shop.

Full rules: `CLAUDE.md` and `docs/PRD.md`.
