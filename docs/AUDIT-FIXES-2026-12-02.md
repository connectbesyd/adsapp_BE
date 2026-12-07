# Audit fixes N1–N7 (2 Dec 2026)

Seven new findings came out of the 2 Dec audit. Fix N1 and N2 before the 10 Dec launch, together with the open 28 Nov Phase 0 items (P1–P5, S1, S2, E5). None of them is an auth bypass or a data leak: all 236 API routes are guarded correctly.

Full evidence is in `audit-plan/AUDIT-2026-12-02.md`. P/S/B/E IDs refer to `audit-plan/AUDIT-PLAN-2026-11-28.md`. Both files are git-ignored.

## Tracker

| ID | Finding | Severity | Effort | Where | Status |
| --- | --- | --- | --- | --- | --- |
| N1 | Appointments availability runs ~62 parallel DB queries per request | High | ½ day | `appointments.service.ts` `availability` | Not started |
| N2 | Token squatting: up to 60 tokens per account per shop | Medium | 2–3 h | `appointments.service.ts` `book` | Done 4 Dec (cap 3) |
| N3 | `/browse/videos` widens the P1 cache risk | Medium | part of P1 (1–1.5 days) | `videos-browse.service.ts` | Code done 4 Dec; cache Valkey node to add on staging |
| N4 | Settings read from the DB several times per request | Low | 1 h | `settings.service.ts` | Done 4 Dec |
| N5 | Reel-request feed uses OFFSET paging | Low | 1–2 h | `reel-requests.service.ts` `forCreator` | Page cap done; keyset later |
| N6 | Phone-hash race shows "phone in use" | Low | 1 h | `profile.service.ts` `verifyContact` | Done 4 Dec |
| N7 | Private screenshots depend on the bucket policy | Check | 15 min | staging Spaces / CDN | Not started |

---

## N1: Appointments availability takes the whole DB pool (High)

**Where:**
- `apps/api/src/modules/appointments/appointments.service.ts`, `availability()`;
- `dayOf()` in `appointment-days.ts`;
- route `GET /browse/shops/:slug/appointments` (`@Public`, `Cache-Control: no-store`).

**Problem.** Each request builds every bookable date: up to 30 (`MAX_DAYS_AHEAD`), or to the month end. It then runs `Promise.all` over all of them, and each date makes 1–2 queries (`appointmentSession.findMany`, then `appointment.findMany` once the day has saved sessions). That is up to ~62 queries at once against a pool of 10 (P3), with no cache. The only limit is 60/min per IP, which IPv6 rotation bypasses (S3). The page re-runs everything each time the customer picks another day.

**Impact.** A few clients on one busy shop's booking page keep every connection busy. Logins, checkout verify and the token board then queue behind them, and with no `connectionTimeoutMillis` they can wait indefinitely.

**Fix.**
1. **Two queries for the whole window.** Load the sessions with one `appointmentSession.findMany({ where: { shopId, date: { gte: dbDate(today), lte: dbDate(end) } }, orderBy: { startsAt: 'asc' } })`. Load the holds with one `appointment.findMany({ where: { sessionId: { in: ids }, isExtra: false, status: { in: TOKEN_HOLDING_STATUSES } }, select: { sessionId, tokenNumber } })`. Group by date in JS; a date with no saved rows falls back to `plannedDay(schedule, date)`.
2. **Detail only for the requested day.** Return `sessions` for `date` only. For other days compute just `bookable` (the same `publicSession` maths) and `openTill`.
3. **Short per-shop cache.** Cache the whole computed window in Valkey under `appt:avail:<shopId>`, for 10–15 s, then pick the day from it. Delete the key on book, cancel (both sides), status move, close, reopen, and settings or schedule changes; otherwise let the TTL expire. There is one key per shop, so the key space is bounded.
4. **Do P3 too:** pool `max`, `connectionTimeoutMillis: 5000`, `statement_timeout`. N1 makes P3 reachable from a public page.

**Tests.**
- `availability` issues at most 4 Prisma calls for a 30-day window (mock call count).
- Same output as today for: a day with saved sessions, a day only planned from the schedule, a closed session, a full session, and a session that is over.
- After `book`, a second `availability` call shows one token fewer (cache invalidated).

**Done when:** one availability request uses ≤ 4 queries; repeated requests within 10 s hit Valkey; existing appointment specs pass.

---

## N2: Token squatting (Medium)

**Where:** `appointments.service.ts`, `book()`; `APPOINTMENT_LIMITS` in `packages/shared/src/appointments.ts`.

**Problem.** The limits are 2 active tokens per user per shop **per day** and 10 bookings an hour. Across a 30-day window, one account can hold **60 tokens at one shop**, built up in 6 hours. Name and phone are free text, and an email-OTP account needs only a throwaway address. Auto-approved tokens are confirmed at once. Pending ones also hold their numbers until the shop answers, or until the token's time passes. The customer can cancel up to the token's time, so tokens can also be released at the last minute.

**Impact.** A competitor with a few throwaway accounts can fill a small clinic's next two weeks; real customers see every session "full". The owner has to cancel each fake token by hand.

**Fix.**
1. Add `APPOINTMENT_LIMITS.UPCOMING_PER_USER_PER_SHOP` (proposed **3**). In the booking transaction, also count the user's upcoming tokens at this shop across **all** dates (`status in UPCOMING`, `expectedAt > now`). Use the advisory lock key `userId:shopId`, without the date, so the all-days count can't be raced. Error `APPOINTMENT_LIMIT { limit, scope: 'shop' }`.
2. Optional: a global cap on upcoming online tokens per user across all shops (e.g. 10).
3. Shop side, later: "Cancel all upcoming tokens of this customer" on the board, with a reason.

**Tests.**
- A 4th upcoming token at the same shop on different days → `APPOINTMENT_LIMIT`.
- Cancelling one frees a slot.
- Two parallel bookings at the limit → exactly one succeeds.

**Done when:** one account can't hold more than the new cap at one shop, across any dates.

**Status (4 Dec 2026): done.** Steps 1 done with cap 3 (`APPOINTMENT_LIMITS.UPCOMING_PER_USER_PER_SHOP`); the advisory lock is now `userId:shopId`; both limits answer `APPOINTMENT_LIMIT { limit, scope: 'day' | 'shop' }`. Step 2 skipped for the pilot; step 3 still open.

---

## N3: `/browse/videos` widens P1 (Medium)

**Where:** `videos-browse.service.ts:46` → `BrowseService.cached`, the same cache as the feed, shops and events.

**Problem.** It's the same pattern as P1: an unbounded key space (rounded point × radius × sort × cap) and whole ranked lists stored in the `noeviction` Valkey, the instance that also holds OTPs, rate limits and BullMQ. There is no per-IP limit.

**Fix.** Nothing separate; make sure the P1 work covers videos:
- [ ] Per-IP limit on `/browse/*`, including `/browse/videos`, `/browse/shops/:slug/videos` and `/browse/shops/:slug/appointments`.
- [ ] Cache on a separate LRU Valkey (`REDIS_CACHE_URL`, `allkeys-lru`, `maxmemory`).
- [ ] Cache compact `[id, score]` tuples and hydrate the page only.
- [ ] Empty answer, without touching the DB, for points outside active areas + 30 km.
- [ ] Single-flight lock on cache misses.

**Done when:** the P1 checklist is done and the video endpoints are covered by it.

**Status (4 Dec 2026).**
- [x] Per-IP limit on every `/browse/*` route (`BrowseRateLimitGuard` on the browse, videos and appointment-availability controllers): `BROWSE_RATE_LIMIT_PER_MINUTE` (120), and `BROWSE_SEARCH_LIMIT_PER_MINUTE` (30) for `q` searches. All per-IP limits now count IPv6 per /64 (`ipKey`, also closes the IPv6 part of S3).
- [x] Cache client `CACHE_REDIS` from `REDIS_CACHE_URL`; unset, it falls back to `REDIS_URL`. **Still to do on staging/production:** create the cache Valkey (`maxmemory` + `allkeys-lru`) and set `REDIS_CACHE_URL`. Until then the cache still shares the `noeviction` instance.
- [ ] Compact `[id, score]` tuples: not done. With the cache on its own LRU instance, a full cache evicts old lists and can't break OTP, rate limits or queues. The area gate, the per-IP limits and single-flight bound the DB work. Revisit if cache memory or hit rate becomes a problem.
- [x] Empty answer, without cache or DB, for points no area reaches (area radius + search radius + 2 km), via `ServiceAreas` (feed, shops, banners, events, videos).
- [x] Single-flight: parallel misses in one process share one load; across instances a `SET … NX EX 10` lock, and the others wait up to 3 s for the value.
- [x] `q` searches are never cached.

---

## N4: Settings read repeatedly per request (Low)

**Where:** `SettingsService.get()` hits the DB on every call. The new code calls it several times in one request:
- `ReelRequestsService.create`: `assertOn`, then `views`;
- `CodeSignupsService.enter`: `get`, then `creditIfReady` → `get(tx)`, then `mine`;
- `VideosService.create`: `mayPost` and `assertMayPost`, twice.

**Fix.** Memoise `get()` in-process for 30 s, and clear the cached value when settings are saved (A-09). Keep `get(tx)` uncached inside transactions that need the current value (`creditIfReady`).

**Done when:** a feed request reads settings at most once; a settings change shows within 30 s.

**Status (4 Dec 2026): done.** `get()` shares one read for 30 s (`SETTINGS_CACHE_MS`), including parallel callers, and returns a copy. A failed read isn't kept. `get(tx)` always reads the rows. `update()` clears the cache on the instance that saved; other instances catch up within 30 s. Note: event checkout and other prices read through `get()` can be up to 30 s old after a price change.

---

## N5: Reel-request feed OFFSET paging (Low)

**Where:** `reel-requests.service.ts`, `forCreator()`: `OFFSET (page-1)*20` with an `ST_DWithin` scan, uncached.

**Fix.** Now: cap `page` in `creatorReelRequestQuerySchema` (e.g. ≤ 50). Later: keyset paging on `(distance_m, id)`. It's fine at pilot scale and only approved creators can reach it.

**Status (4 Dec 2026):** the cap was already in place (`page` 1–50 in `creatorReelRequestQuerySchema`). Keyset paging stays for later.

---

## N6: Phone-hash race message (Low)

**Where:** `profile.service.ts`, `verifyContact()`.

**Problem.** If two accounts verify the same phone at the same moment, the loser fails on the unique `code_signups.phone_hash`. `isUniqueViolation` reports that as "phone in use", which is wrong when the phone was free. There is no money impact; the unique key holds.

**Fix.** Check which constraint failed. On `code_signups_phone_hash_key`, retry the transaction once, so `creditIfReady` now finds the hash taken and marks the sign-up `refused`. Only a `users` phone unique violation becomes `PHONE_IN_USE`.

**Test:** a simulated P2002 on `phone_hash` leaves the phone verified and the sign-up `refused`.

**Status (4 Dec 2026): done.** `uniqueViolationIndex()` in `prisma-errors.ts` reads the index name from the pg adapter's error. `verifyContact` retries once on `code_signups_phone_hash_key`; only other unique violations (the `users` phone/email) become `PHONE_IN_USE` / `EMAIL_IN_USE`.

---

## N7: Private screenshots and the bucket policy (check on staging)

Creator screenshots are uploaded without `public-read` (`presignPutPrivate`, keys `private/creator-applications/<userId>/<uuid>`). They stay private only if the Spaces bucket has no bucket-level public-read policy, and the CDN serves only public-ACL objects.

**Check:**
- [ ] On staging, upload a screenshot through the app.
- [ ] `curl -I <MEDIA_CDN_URL>/private/creator-applications/<real key>` → **403**.
- [ ] The direct Spaces URL → **403**.
- [ ] The admin's 5-minute signed link → 200.
- [ ] Record the bucket policy in the deploy docs when `infra/deploy` is created.

---

## Open decisions

- [x] **N2 cap value:** 3 upcoming tokens per shop across all days (done 4 Dec).
- [x] **N2 global cap:** not for the pilot; revisit if squatting spreads across shops.
- [ ] **N1 cache TTL:** 10 s or 15 s? Shorter means fresher "tokens left"; booking always re-checks under a row lock, so a stale count can't double-book.
- [ ] **P1 infra:** second Valkey for cache (~$15/month). Needed for N3. The code is ready: set `REDIS_CACHE_URL` once the node exists.

## Order of work

1. N1 together with P3 (½ day).
2. N2 (2–3 h).
3. P1 + N3 + P2 (1–1.5 days).
4. N7 check during staging setup.
5. N4–N6 after launch.
