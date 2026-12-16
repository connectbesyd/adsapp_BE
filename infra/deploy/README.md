# Deploying Adsapp (staging and production)

How the backend runs on DigitalOcean (PRD §12–13). One Docker image
(`infra/docker/api.Dockerfile`) runs as the API, the worker and the one-off
steps (migrations, seed, `admin:create`); only the command differs.

| Server | Runs | File |
| --- | --- | --- |
| Production app Droplet | Caddy, API (and later the web and admin apps) | `production/compose.app.yml` |
| Production worker Droplet | Worker (every queue, or all but `media`) | `production/compose.worker.yml` |
| Production photo Droplet(s) | Worker for the `media` queue only, as many as needed | `production/compose.media.yml` |
| Managed PostgreSQL + pool | Data (API and worker connect through the pool) | DigitalOcean |
| Managed Valkey × 2 | Main (OTP, limits, queues) and cache (browse feed) | DigitalOcean |
| Staging Droplet | All of the above in Docker, plus PgBouncer | `staging/compose.yml` |

Traffic: browser → Cloudflare (proxy on, SSL Full strict) → Caddy on port 443
→ API container. Caddy trusts only Cloudflare's addresses and gives the API the
visitor's IP (`Caddyfile`, so `TRUST_PROXY=1`).

## 1. One-time setup

Follow PRD §13.2 for the account, VPC, Droplets and firewall. On top of that:

1. **PostgreSQL.**
   - `CREATE EXTENSION postgis;` in database `adsapp`, and an app user (not `doadmin`).
   - Create a connection pool: mode **transaction**, database `adsapp`, that user.
     Pool size: at least `API_REPLICAS` × API `DB_POOL_MAX` + worker `WORKER_DB_POOL_MAX`
     (× `WORKER_REPLICAS`) + each photo Droplet's `MEDIA_DB_POOL_MAX` (2) + 2;
     each API container has its own pool (2 × 10 + 5 + 2 = 27 with the defaults,
     plus 2 per photo Droplet). A 1 GiB
     cluster allows about 22 connections in total: there, use `DB_POOL_MAX=7`
     (2 × 7 + 5 + 2 = 21) or take a larger cluster.
   - Download the cluster's **CA certificate**; it goes on both Droplets as
     `certs/db-ca.crt`. The API connects with `sslmode=verify-full&sslrootcert=/certs/db-ca.crt`
     (see `production/api.env.example`). Plain `sslmode=require` does not connect.
2. **Valkey: two clusters.** Main: eviction policy `noeviction`, alert at 70%
   memory. Cache: eviction policy `allkeys-lru`. Same VPC and trusted sources.
   Their `rediss://` private URLs go in `REDIS_URL` and `REDIS_CACHE_URL`.
3. **Spaces.** Buckets `adsapp-media` (production) and `adsapp-staging-media`,
   CDN on, a key per environment. Private screenshots (`private/…`) must not be
   public: see check 5 below. Then set the lifecycle rule once per bucket
   (uploads never confirmed expire after a day, audit LIM-10), from any Droplet:
   `docker compose -f compose.app.yml --profile tools run --rm seed node dist/cli/media-lifecycle.js`
   (it prints the rules it set; `--show` only prints them).
4. **Cloudflare.**
   - DNS for the web, API and admin domains (and the staging ones) → the
     Droplet, proxy on.
   - SSL/TLS mode **Full (strict)**; SSL/TLS → Origin Server → create a
     certificate for `adsapp.in, *.adsapp.in`; save it on the app and staging
     Droplets as `certs/origin.pem` and `certs/origin.key` (`chmod 600`).
   - Turnstile → Add site (hostname = the admin domain) → `TURNSTILE_SITE_KEY`
     and `TURNSTILE_SECRET_KEY` in production `api.env` (required).
   - Rate limiting (audit P2, decided 16 Dec 2026). The free plan allows one
     rule, counted over 10 seconds, matching the path only. Security rules →
     Create rule → Rate limiting rules:
     - Name `Page loads per visitor`. Requests whose URI Path starts with
       `/s/`, `/events/` or `/videos/` (or "Edit expression" and paste
       `starts_with(http.request.uri.path, "/s/") or starts_with(http.request.uri.path, "/events/") or starts_with(http.request.uri.path, "/videos/")`).
     - With the same characteristics: IP. When rate exceeds: 100 requests
       per 10 seconds. Action: Managed Challenge (on the free plan only the
       requests over the rate are challenged). Leave "Also apply rate
       limiting to cached assets" off.
     - Why: the web server renders shop, offer, event and video pages with
       `SSR_BROWSE_KEY`, so the API can't limit each visitor there (those
       calls share `BROWSE_SSR_LIMIT_PER_MINUTE`); this rule does. 100 is
       high on purpose: the app prefetches these pages as cards scroll into
       view (about two per offer card), and carriers put many users behind
       one IPv4. The rule also counts the API's own `/events/…` and
       `/videos/…` calls (the free plan can't tell the hosts apart); they
       are few. Everything else (OTP, logins, browse) the API limits per IP
       itself, so no second rule is needed. If real users see the check
       page, raise the number.
     - Check after deploying (each line is one "not found" shop page):
       `for i in $(seq 1 130); do curl -s -o /dev/null -w "%{http_code}\n" https://adsapp.in/s/rate-test-$i; done | sort | uniq -c`
       → about 100 × `404`, the rest `403` (the challenge).
5. **Container registry** (DigitalOcean): `doctl registry login` on each Droplet.
6. **On each Droplet**, as the deploy user: copy this `infra/deploy` folder (or
   clone the repo), then in `production/` or `staging/`:
   ```bash
   cp .env.example .env          # image, domains, migration URL
   cp api.env.example api.env    # every CHANGE-ME filled in
   mkdir -p certs && chmod 700 certs
   ```
   Secrets: `openssl rand -base64 48`, different per secret and per environment.

## 2. Building an image

Until CI does it (REMAINING §7), from the repo root:

```bash
tag=$(git rev-parse --short HEAD)
docker build -f infra/docker/api.Dockerfile -t registry.digitalocean.com/adsapp/api:$tag .
docker push registry.digitalocean.com/adsapp/api:$tag
```

## 3. Deploying

From `infra/deploy` on the server:

```bash
./deploy.sh staging <tag>                 # staging Droplet
./deploy.sh production-app <tag>          # app Droplet: migrates, then starts
./deploy.sh production-worker <tag>       # worker Droplet, after the app
./deploy.sh production-media <tag>        # each photo Droplet, after the app
```

**Scaling the workers (audit LIM-8, LIM-17).** `WORKER_QUEUES` (in the
Droplet's `.env`) picks the queues a worker runs: `all`, a list (`media`) or
all minus some (`all,-media`). Every queue must be run somewhere.
- Photos: each photo Droplet (`compose.media.yml`) handles about 1 photo a
  second per vCPU; set `MEDIA_CONCURRENCY` to its vCPU count. Once one runs,
  set `WORKER_QUEUES=all,-media` on the main worker. Add Droplets before a
  festival; uploads fail with `MEDIA_NOT_READY` when photos wait over 30 s.
- Push: another Droplet with `compose.worker.yml` and
  `WORKER_QUEUES=notifications`; `NOTIFY_CONCURRENCY` (jobs at once, default 4)
  × `PUSH_PARALLEL` (FCM requests per job, default 20) per copy.
- The worker's statements may run 5 minutes (`WORKER_DB_STATEMENT_TIMEOUT_MS`,
  default 300000); the API keeps 30 s. A scheduled job that fails twice in a
  row sends a Discord alert, and another when it works again (LIM-11).

The script pulls the image, runs `prisma migrate deploy` (direct connection,
`MIGRATE_DATABASE_URL`), starts the containers and waits for `/health`.

**First deploy only:**

```bash
./deploy.sh production-app <tag> --seed   # categories, plan levels, 10 packages
docker compose -f compose.app.yml --profile tools run --rm \
  -e ADMIN_EMAIL=owner@adsapp.in -e ADMIN_PASSWORD='…' seed node dist/cli/create-admin.js
# India Post's pincode directory (CSV from data.gov.in, "All India Pincode
# Directory"): shops can't save a location until it is loaded. Safe to re-run
# when India Post updates it; the worker rebuilds the places within the hour.
docker compose -f compose.app.yml --profile tools run --rm \
  -v /root/pincodes.csv:/tmp/pincodes.csv:ro seed node dist/cli/import-pincodes.js /tmp/pincodes.csv
```

The seed values are placeholders until the company confirms them (REMAINING
§6); the super admin changes them in the admin panel. Package prices start at
₹0, which means "not on sale".

**Rolling back:** deploy the previous tag. Migrations are not undone, so every
migration must still work with the previous image (add columns first, remove
them in a later release).

## 4. Checks after the first deploy (staging, then production)

1. `curl -s https://<API_DOMAIN>/health` gives `{"status":"ok",…}`.
2. **Client IP (audit NV1).** Log in to the admin panel from a phone on mobile
   data. The `admin.login` entry in the activity log must show the phone's
   public IP (compare with a "what is my IP" page). If it shows a Cloudflare
   address or `127.0.0.1`, every user shares one rate limit: check the
   Caddyfile and `TRUST_PROXY=1`.
3. **Direct access is closed.** `curl -k https://<droplet-ip>/health` from
   outside must time out (Cloud Firewall allows only Cloudflare).
4. **Database pool.** On staging, run a real flow (sign up, publish a shop,
   claim a coupon, book a token) and check the API log for
   `prepared statement` errors: the API goes through PgBouncer there exactly
   as in production.
5. **Private files (audit N7).** Upload a creator screenshot through the
   app. `curl -I` on its CDN URL and on its direct Spaces URL must give 403;
   the admin's 5-minute link must give 200. The same 403 for a photo's
   `private/originals/…` and an unconfirmed `private/incoming/…` upload.
   Write the bucket policy down here.
6. **Uploads.** Try a file over the size limit and a wrong file type; both
   must be refused. Upload a phone photo: confirm answers within a few
   seconds (it needs the **worker** running), `sm`/`md`/`lg` WebP load from
   the CDN with `Cache-Control: … immutable`, and have no EXIF
   (`exiftool` shows no GPS).
7. **Load test** `/browse/feed` with about 2,000 seeded offers (staging).

## 5. Not covered yet

- Images for the web and admin apps (frontend repo, no Dockerfile yet). The
  compose files already route to them: set `WEB_IMAGE`, `ADMIN_IMAGE` and
  `COMPOSE_PROFILES=frontend` in `.env` once they exist. Until then those
  domains answer 502.
- CI/CD (GitHub Actions: tests, build, push, deploy to staging, approval for
  production).
