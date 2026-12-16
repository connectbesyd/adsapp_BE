# Adsapp API — Frontend Developer Guide

Everything the web app (end users + shop dashboard + staff) and the admin panel need from the backend: how to connect, log in, handle errors, upload photos and take payments, plus the request and response of **every endpoint**.

- **Generated:** 10 December 2026, from the API's live OpenAPI document and its source code (`addsapp_BE`). Sections 13, 14 and the appendices are generated, so the field names and types match the code exactly.
- **If this file and the API disagree, the API wins.** In development the API serves the same data interactively at `http://localhost:4001/docs` (Swagger UI) and as raw JSON at `http://localhost:4001/docs-json`, which you can feed to a type generator.
- **Shared code:** the backend publishes `@adsapp/shared` (`addsapp_BE/packages/shared`), with the zod schemas, TypeScript types, enums, error codes and helpers (`imageSrcSet`, `ErrorCode`, `RADII_KM`, …) used here. Import from it rather than copying types by hand.

## Contents

1. [The three apps and who calls what](#1-the-three-apps-and-who-calls-what)
2. [Running the backend locally](#2-running-the-backend-locally)
3. [Request basics](#3-request-basics)
4. [Authentication and sessions](#4-authentication-and-sessions)
5. [Errors](#5-errors)
6. [Rate limits and the "are you human" check](#6-rate-limits-and-the-are-you-human-check)
7. [Lists and paging](#7-lists-and-paging)
8. [Photos: showing and uploading](#8-photos-showing-and-uploading)
9. [Location, browsing and analytics](#9-location-browsing-and-analytics)
10. [Payments (Razorpay)](#10-payments-razorpay)
11. [Notifications and push](#11-notifications-and-push)
12. [Rules the UI must follow, by feature](#12-rules-the-ui-must-follow-by-feature)
13. [Endpoint index](#13-endpoint-index) (all 255 endpoints in one table)
14. [Endpoint reference](#14-endpoint-reference) (request and response for each)
- [Appendix A. Common types](#appendix-a-common-types)
- [Appendix B. Error codes](#appendix-b-error-codes)

---

## 1. The three apps and who calls what

| App | Users | Routes it calls | Session cookie |
|---|---|---|---|
| **Web app** (Next.js PWA, `WEB_APP_URL`, local `http://localhost:3100`) | Guests, end users (`user`), shop owners (`owner`) | `/browse/*`, `/auth/*`, `/me/*`, `/shop/*`, everything not under `/admin` | `adsapp_rt` |
| **Web app, staff login** (same app) | Shop staff (`staff`) | `/auth/staff/*`, the `/shop/*` routes their permissions allow | `adsapp_staff_rt` |
| **Admin panel** (`ADMIN_APP_URL`, local `http://localhost:3101`) | `super_admin`, `admin`, `manager`, `support` | `/auth/admin/*`, `/admin/*`, `/notifications/*` | `adsapp_admin_rt` |

**Origins are enforced on the server.** `/admin/*` and `/auth/admin/*` answer only the admin panel's origin; every other route answers only the web app's origin. A call from the wrong origin gets **403**, even with a valid token. So the admin panel can't call `/browse/feed`, and the web app can't call `/admin/*`.

Roles at a glance:

| Role | Logs in with | Notes |
|---|---|---|
| `user` | Phone OTP (WhatsApp), email OTP or Google | Every new account starts as `user`. |
| `owner` | Phone or email OTP (**no Google**) | Created by the owner sign-up flow. Can also do everything a `user` can (follow, like, order…), except at their own shop. |
| `staff` | Login ID + password made by the owner | Shop-only account. Cannot use customer routes (`/me/*`, claim, follow, like). |
| `super_admin` / `admin` / `manager` / `support` | Email + password + email OTP | Admin panel only. Each admin route lists the roles allowed. |

---

## 2. Running the backend locally

```bash
cd addsapp_BE
cp .env.example .env
pnpm install
pnpm infra:up            # Postgres+PostGIS :5434, Valkey :6380, S3 (SeaweedFS) :9000, Mailpit :8025
pnpm db:migrate && pnpm db:seed
pnpm --filter api dev         # API on http://localhost:4001
pnpm --filter api dev:worker  # REQUIRED for photo uploads, go-live timers, notifications
```

Useful for frontend work:

- **CORS:** `CORS_ORIGINS=http://localhost:3100,http://localhost:3101` in `.env`. Run the web app on **3100** and the admin panel on **3101**, or add your ports there.
- **Login without WhatsApp:** with `WHATSAPP_ENABLED=false`, phone codes are printed in the API console. The test phones `9000000001`, `9000000002`, `9000000003` always accept code **`123456`** (`OTP_TEST_PHONES` / `OTP_TEST_CODE`; refused in production).
- **Email codes** (owner sign-up, admin login) go to Mailpit: open `http://localhost:8025`.
- **Admin account:** `ADMIN_EMAIL=… ADMIN_PASSWORD=… pnpm admin:create` creates the super admin. Others are invited from the panel.
- **Photos** are served from `MEDIA_CDN_URL` (local `http://localhost:9000/adsapp-media`). Allow that host in `next.config` images if you use `next/image`.
- **Turnstile (captcha)** uses Cloudflare's test site key `1x00000000000000000000AA` locally, which always passes.
- **Pincodes:** a shop location needs a real Indian pincode. The seed adds a few Kerala ones; import the full list with `pnpm --filter api pincodes:import <csv>`.

---

## 3. Request basics

- **Base URL:** `http://localhost:4001` locally. Production is a separate API host on the same site as the web app (e.g. `api.adsapp.in` next to `adsapp.in`), so cookies work. Keep it in one env var (e.g. `NEXT_PUBLIC_API_URL`).
- **Body:** JSON (`Content-Type: application/json`). Every response is JSON except the two invoice pages (HTML) and `GET /admin/revenue?format=csv`.
- **Auth header:** `Authorization: Bearer <accessToken>` on every route that needs login.
- **Cookies:** send `credentials: 'include'` on the `/auth/*` calls (login, refresh, logout), so the httpOnly refresh cookie is set and sent. Including it on every call is harmless.
- **IDs** are UUID strings. Shops also have a `slug` used in public URLs (`/browse/shops/{slug}`, which also takes the shop's id, for shop QR codes).
- **Dates and times:** the API sends ISO 8601 date-times in **UTC** (`2026-12-10T04:30:00.000Z`). **Show them in India time (Asia/Kolkata).** Plain days are `YYYY-MM-DD` (India days). Clock times in timings and sessions are `"HH:MM"` 24-hour (`"24:00"` allowed as a closing time).
- **Money is integer paise.** `29900` = ₹299.00. Divide by 100 only for display. Package and pack prices are **excluding GST** unless the field says `WithGst` (e.g. `priceWithGst`). Never send prices to the API; it always calculates them itself.
- **Phone numbers:** send a 10-digit Indian mobile with or without `+91`, `91` or `0`; spaces and dashes are fine. The API stores and returns `+919876543210`.
- **Emails** are trimmed and lower-cased by the API.
- **Validate on the client only for quick feedback.** Use the zod schemas from `@adsapp/shared` with react-hook-form, but always show the server's errors too: the server decides (section 5).

---

## 4. Authentication and sessions

### 4.1 Tokens

Every login answers with the same `AuthResult`:

```ts
type AuthResult = {
  accessToken: string;   // JWT, send as "Authorization: Bearer …"
  expiresIn: number;     // seconds (900 = 15 minutes)
  user: { id: string; role: UserRole; name: string | null; phone: string | null; email: string | null };
  isNewUser: boolean;    // true when this login created the account
};
```

…and sets a **refresh token in an httpOnly cookie**. The cookie is never in the body and JavaScript can't read it.

| Session | Cookie | Sent only to | Refresh | Logout | Refresh lifetime |
|---|---|---|---|---|---|
| End user / owner | `adsapp_rt` | `/auth` | `POST /auth/refresh` | `POST /auth/logout` | 30 days |
| Staff | `adsapp_staff_rt` | `/auth/staff` | `POST /auth/staff/refresh` | `POST /auth/staff/logout` | 30 days |
| Admin | `adsapp_admin_rt` | `/auth/admin` | `POST /auth/admin/refresh` | `POST /auth/admin/logout` | 30 min idle (each refresh extends it) |

The cookies have separate names, so a person can be logged in as a customer and as staff, or use the web app and admin panel in one browser.

**How the client should handle tokens:**

1. Keep the access token **in memory** (a module variable or React context), not in localStorage.
2. **On app start**, call the refresh route. `200` = logged in (store the token, use `user`). `401 SESSION_EXPIRED` = guest.
3. Send `Authorization: Bearer …` on every call that needs login, and on public routes marked "login optional" when you have a token.
4. On **`401 TOKEN_EXPIRED`**: call refresh **once** (share one in-flight refresh between parallel requests), then retry the original request once.
5. On **`401 SESSION_EXPIRED`** or **`401 UNAUTHORIZED`** after a refresh: clear the user, show login.
6. On **`403 ACCOUNT_BLOCKED`**: log out and show "This account is disabled".
7. Refresh tokens rotate on every refresh. Two tabs refreshing within 15 s are fine.

```ts
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

async function refresh(): Promise<boolean> {
  refreshing ??= fetch(`${API}/auth/refresh`, { method: 'POST', credentials: 'include' })
    .then(async (r) => {
      if (!r.ok) { accessToken = null; return false; }
      accessToken = (await r.json()).accessToken;
      return true;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...init.headers,
    },
  });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && body?.code === 'TOKEN_EXPIRED' && retry && (await refresh())) {
      return api<T>(path, init, false);
    }
    throw new ApiError(res.status, body);   // body = { code, message, details? }
  }
  return body as T;
}
```

The staff and admin apps use the same pattern with their own refresh route.

> An **expired** token on a "login optional" route (like `/browse/feed`) still answers `TOKEN_EXPIRED`, so refresh first instead of quietly browsing as a guest.

### 4.2 End user login (U-11)

**Phone (WhatsApp) or email OTP:**

1. `POST /auth/otp/send` with `{ channel: 'whatsapp', phone }` or `{ channel: 'email', email }` → `{ expiresIn, resendIn }`.
   - Show a countdown from `resendIn` before enabling "Resend". The wait grows: 30 s, 1 min, 2 min, 5 min.
   - `403 CAPTCHA_REQUIRED { siteKey }` → show Turnstile, then send the same body with `captchaToken` (section 6).
   - `503 WHATSAPP_UNAVAILABLE` → offer email login instead.
2. `POST /auth/otp/verify` with the same channel + contact, `code` (6 digits) and `consent: true` (the "By continuing you agree to the Terms and Privacy Policy" line) → `AuthResult`. The account is created on first login (`isNewUser: true`).
   - `OTP_INVALID { attemptsLeft }`, `OTP_TOO_MANY_ATTEMPTS` (request a new code), `OTP_EXPIRED`, `OTP_LOCKED { retryAfter }`.
   - `ADMIN_LOGIN_REQUIRED` = an admin tried the customer login.

**Google:** use Google Identity Services, then `POST /auth/google { idToken: credential, consent: true }` → `AuthResult`. Shop owners and staff get `403 OTP_LOGIN_REQUIRED` ("Log in with phone or email"). `503 GOOGLE_UNAVAILABLE` = not set up on this server.

**Login gate:** browsing never needs login. Follow, like, claim, order, book, report, post an event or video call a `requireLogin()` that opens the OTP sheet and returns the user to the same screen.

### 4.3 Shop owner sign-up (S-01) and login

Sign-up is phone first, then email. There is **no Google option** for shops.

1. `POST /auth/owner/signup/phone { phone }` → `{ expiresIn, resendIn }`. `409 ALREADY_REGISTERED` → show "Log in instead".
2. `POST /auth/owner/signup/phone/verify { phone, code }` → `{ signupToken, expiresIn }` (valid 30 minutes).
3. `POST /auth/owner/signup/email { signupToken, email }` → `{ expiresIn, resendIn }`. `ALREADY_REGISTERED` again possible. `SIGNUP_EXPIRED` → restart at step 1.
4. `POST /auth/owner/signup/email/verify { signupToken, email, code, consent: true }` → `AuthResult` with `role: 'owner'`. `409 EMAIL_IN_USE` (only after the code is right) means the email belongs to another account.
5. Open the shop wizard (section 12.1).

**Owner login** uses the normal OTP login (`/auth/otp/send` + `/auth/otp/verify`) with the phone or email; the result has `role: 'owner'`. Then call `GET /shop`: `404 SHOP_NOT_SET_UP` means the wizard hasn't started, so open it.

### 4.4 Staff login (S-18)

The owner creates staff at `POST /shop/staff { name, username? }`, which returns the **login ID** (`<username>@<shop-slug>`) and a **temporary password, shown only once**.

1. `POST /auth/staff/login { loginId, password }` → `AuthResult` (`role: 'staff'`) + staff cookie.
2. With a temporary password it answers `403 PASSWORD_CHANGE_REQUIRED`: ask for a new password (8+ characters) and send the same body plus `newPassword` and `consent: true`.
3. Errors: `401 INVALID_CREDENTIALS` (unknown ID or wrong password, same answer for both), `ACCOUNT_LOCKED { retryAfter }`, `403 STAFF_DISABLED` (the shop's package no longer includes staff), `ACCOUNT_BLOCKED`.
4. Change password later: `POST /auth/staff/password { currentPassword, newPassword }`. A forgotten password is reset by the owner (`POST /shop/staff/{id}/reset-password`).

Staff can only open the dashboard screens their permissions allow (section 4.6).

### 4.5 Admin login (A-01, A-02)

1. `POST /auth/admin/login { email, password }` → `{ challengeId, expiresIn, resendIn }` and an email with a code.
   - Wrong password: `401 INVALID_CREDENTIALS` (unknown emails get the same answer). `ACCOUNT_LOCKED { retryAfter }` after 5 wrong tries from this IP (15 min).
   - `403 CAPTCHA_REQUIRED { siteKey }` after many wrong tries for that email: show Turnstile, resend with `captchaToken`.
2. `POST /auth/admin/login/verify { challengeId, code }` → `AuthResult` + admin cookie.
3. Sessions end after **30 minutes without a refresh**. Refresh while the panel is in use; show the login screen on `SESSION_EXPIRED`.

**Invites and password resets:** the invite email links to `<ADMIN_APP_URL>/setup-password#token=…`. That page reads the token from the URL **hash** and calls `POST /auth/admin/setup-password { token, password }` (password 12+ characters) → `204`. Then the admin logs in normally. `SETUP_LINK_INVALID` = used, expired (48 h) or replaced.

### 4.6 Shop dashboard permissions

Every `/shop/*` route works on the caller's own shop. The API takes the shop from the login, so **never send a shop id**. Each route in the reference shows the permission it needs:

| Permission | What | Owner | Staff |
|---|---|---|---|
| `shop.view` | Dashboard home, shop details, status card | ✅ | ✅ |
| `shop.catalog` | Items, offers, coupons | ✅ | ✅ |
| `shop.orders` | Orders | ✅ | ✅ |
| `shop.redeem` | Redeem coupons | ✅ | ✅ |
| `shop.appointments` | Token board, sessions, walk-ins | ✅ | ✅ |
| `shop.profile` | Profile, photos, location, timings, delivery settings, publish, banners, videos, reel requests, WhatsApp alert settings, booking settings | ✅ | ❌ |
| `shop.insights` | Charts | ✅ | ❌ |
| `shop.billing` | Package, payments, invoices, WhatsApp credits | ✅ | ❌ |
| `shop.staff` | Staff logins | ✅ | ❌ |

Use these to hide menu items for staff. The server still answers `403 FORBIDDEN` if one is called, `404 SHOP_NOT_SET_UP` for an owner without a shop, and `403 STAFF_DISABLED` for paused staff.

---

## 5. Errors

Every error has the same body:

```ts
type ApiErrorBody = {
  code: ErrorCode;                     // e.g. "PLAN_LIMIT_REACHED"; all codes in Appendix B
  message: string;                     // English text, fine as a fallback, but map codes to your own copy
  details?: Record<string, unknown>;   // extra data per code, listed in Appendix B
};
```

- **Switch on `code`, never on `message`.** `ErrorCode` is exported from `@adsapp/shared`.
- **Field errors** (`400 VALIDATION_FAILED`): `details.issues` is `[{ path, message }]`, where `path` is a dot path like `"phone"` or `"timings.mon.0.open"`. Map them onto the form:

  ```ts
  if (err.body.code === 'VALIDATION_FAILED') {
    for (const { path, message } of err.body.details.issues) form.setError(path, { message });
  }
  ```

- **`Retry-After`:** when `details.retryAfter` (seconds) exists, the same number is also in the `Retry-After` header. Show "Try again in N min".
- **What the statuses mean here:**

| Status | Typical codes | What the UI does |
|---|---|---|
| 400 | `VALIDATION_FAILED`, `BAD_REQUEST`, OTP errors | Show field or inline errors |
| 401 | `TOKEN_EXPIRED` → refresh and retry; `SESSION_EXPIRED` / `UNAUTHORIZED` → login | See 4.1 |
| 403 | `FORBIDDEN`, `ACCOUNT_BLOCKED`, `CAPTCHA_REQUIRED`, `STAFF_DISABLED`, posting blocked | Message, or the captcha step |
| 404 | `NOT_FOUND`, `SHOP_NOT_SET_UP` | Empty or "not available" state; open the wizard for `SHOP_NOT_SET_UP` |
| 409 | `ALREADY_*`, `*_STATE_INVALID`, `PRICE_CHANGED`, `PLAN_LIMIT_REACHED` | Refresh the data and explain |
| 422 | `MEDIA_INVALID`, `OUTSIDE_*`, `SHOP_INCOMPLETE`, business rules | Explain what to fix |
| 429 | `RATE_LIMITED`, `OTP_LOCKED`, `ACCOUNT_LOCKED` | Wait `retryAfter` |
| 503 | `PAYMENTS_UNAVAILABLE`, `WHATSAPP_UNAVAILABLE`, `MEDIA_NOT_READY` | "Not available right now", and a retry where it makes sense |
| 500 | `INTERNAL` | Generic "Something went wrong" |

---

## 6. Rate limits and the "are you human" check

- Any route can answer `429 RATE_LIMITED { retryAfter }`. Limits are generous (Indian carriers put many people on one IP) but don't loop retries. Wait `retryAfter`.
- Browsing has its own per-IP limit, lower for text searches (`q`). **Debounce search boxes** (about 300 ms) and don't search under 2 characters (the API needs `q` to be 2–60 characters).
- Likes: 60 a minute per user. Videos: 20 an hour. Appointments: 10 bookings an hour.
- **Cloudflare Turnstile** (`CAPTCHA_REQUIRED`, 403, `details.siteKey`) can come from `POST /auth/otp/send`, `/auth/owner/signup/phone`, `/auth/owner/signup/email` and `/auth/admin/login`. Render the Turnstile widget with `siteKey`, then **send the same request again** with the widget's token as `captchaToken` in the body. A used or invalid token gets `CAPTCHA_REQUIRED` again, so reset the widget.

---

## 7. Lists and paging

Two styles, depending on the endpoint (the response shape tells you which):

- **Page numbers:** query `page` (from 1) → `{ items, page, hasMore }`. Browse lists give **20 a page**, shop items and offers **50**. Load the next page while `hasMore` is true (infinite scroll). Browse pages come from a 60-second server cache, so posts don't jump or repeat while scrolling.
- **Cursors:** some lists (notifications, activity log, admin payments and subscriptions, banners review, coins, code sign-ups, WhatsApp history) return the array under their own name plus `nextCursor`, e.g. `{ notifications: [...], unreadCount, nextCursor }`. Pass `cursor=<nextCursor>` (and optionally `limit`) for the next page; `nextCursor: null` means the end.

Some short lists return everything at once (e.g. `{ banners: [...] }`, `{ coupons: [...] }`).

---

## 8. Photos: showing and uploading

### 8.1 Showing photos

Every photo in a response is a `Media` (Appendix A):

```ts
type Media = { key: string; url: string; sizes: { sm: string; md: string; lg: string } };
```

`url` is the `md` size. All are WebP on the CDN, cached for a year. Use `srcset` so phones load small files:

```tsx
import { imageSrcSet } from '@adsapp/shared';
<img src={m.url} srcSet={imageSrcSet(m)} sizes="(max-width: 640px) 100vw, 480px" alt="" />
```

`sm` is 480 px wide (logos 128 px square, area banners 800×300), `md` 1080 px, `lg` 1600–1920 px.

### 8.2 Uploading photos (three steps)

The file never goes through the API: the browser uploads it straight to storage.

1. **Ask for a ticket:** `POST …/uploads { kind?, contentType, size }` → `{ key, uploadUrl, headers, expiresIn }`. `contentType` is `image/jpeg`, `image/png` or `image/webp`; `size` is the exact byte count, max 10 MB.
2. **Upload:** `PUT uploadUrl` with the file as the body and **exactly the `headers` returned** (no `Authorization`, no `credentials`).
3. **Confirm:** `POST …/uploads/confirm { key }` → `Media`. The server checks it's a real image, turns it upright, removes GPS/camera data and makes the WebP sizes. This can take a few seconds (it waits up to 30 s).
4. **Save:** put the confirmed `key` in the form you save (e.g. `PUT /shop/photos { signboardPhoto: key, … }`) and use the returned `Media` for the preview.

```ts
async function uploadPhoto(file: File, ticketPath: string, confirmPath: string, kind?: string) {
  const blob = await shrink(file, 2560); // optional: longest side 2560 px (MEDIA_LIMITS.CLIENT_MAX_SIDE), faster uploads
  const t = await api<UploadTicket>(ticketPath, {
    method: 'POST', body: JSON.stringify({ kind, contentType: blob.type, size: blob.size }),
  });
  const put = await fetch(t.uploadUrl, { method: 'PUT', headers: t.headers, body: blob });
  if (!put.ok) throw new Error('Upload failed');
  return api<Media>(confirmPath, { method: 'POST', body: JSON.stringify({ key: t.key }) });
}
```

| What | Ticket | Confirm | `kind` / notes |
|---|---|---|---|
| Shop logo, shop-front, banner, gallery, area banner | `POST /shop/uploads` | `POST /shop/uploads/confirm` | `logo` (square, ≥128 px), `signboard`, `banner`, `photo`, `area_banner` (cropped to 8:3, at least 1200×450) |
| Item photo, offer photo | `POST /shop/catalog/uploads` | `POST /shop/catalog/uploads/confirm` | `item`, `poster` (offer photos) |
| Event photo | `POST /events/uploads` | `POST /events/uploads/confirm` | — |
| Reel request photo | `POST /shop/reel-requests/uploads` | `POST /shop/reel-requests/uploads/confirm` | — |
| Report photo | `POST /reports/uploads` | `POST /reports/uploads/confirm` | send the key as `photo` |
| Creator YouTube Studio screenshot | `POST /me/creator/uploads` | **none** | Private file; just PUT it and send the `key` in the application |

Errors: `422 MEDIA_INVALID { field, reason }` with `reason` = `not_image` | `too_small` | `too_large` | `missing` (explain it; "too small" means the picture is under the minimum size). `503 MEDIA_NOT_READY` = the image worker is busy, so try confirm again. Photos uploaded but never saved are deleted after 24 hours.

---

## 9. Location, browsing and analytics

- The browser sends **`lat`, `lng`** (current GPS, a typed place, a dropped pin or a saved location) on every browse call. The server **never stores a guest's location**, so keep the chosen location on the client (and in `/me/locations` for logged-in users).
- **`radiusKm` must be one of `1, 3, 5, 10, 20, 30`** (default 5). Anything else is `400`. Use `RADII_KM` from `@adsapp/shared`.
- Places (towns and areas): `GET /browse/places?lat&lng` (nearby places with live shops) or `GET /browse/places?q=` (search by name, district or pincode). Opening a place = using its `lat`, `lng` and `radiusKm` in the normal feeds.
- Categories for filters and the shop wizard: `GET /categories` (filter by `category=<slug>`).
- Feeds: `GET /browse/feed` (offers and coupons: `type=all|offers|coupons`, `sort=popular|distance|newest`), `/browse/shops` (list and map), `/browse/banners` (area banners to show first), `/browse/events`, `/browse/videos`. Shared links open `/browse/shops/{slug}`, `/browse/offers/{id}`, `/browse/events/{id}`.
- **Personal fields** (`liked`, `saved`, `isFollowing`, `isSaved`, `coupon.claimed`) are `null` for guests. Send the token to get them.
- `distanceM` is rounded to about 1 km for caching. Recompute on the device for exact distance if needed.
- **Analytics:** after a shop page, offer card or item is actually shown (in the browser, not in server rendering), send `POST /track { type, shopId, refId?, deviceId? }` with `type` = `visit` | `offer_view` | `coupon_click` | `item_click`. Guests send a random `deviceId` (8–64 characters of `A–Z a–z 0–9 _ -`) kept in localStorage. It always answers `204`. **Shares are not tracked**: the Share button only opens the share sheet, WhatsApp or Copy link.

---

## 10. Payments (Razorpay)

Load Razorpay Checkout (`https://checkout.razorpay.com/v1/checkout.js`). The API creates every payment at the current price and gives you the public `keyId`; never send amounts.

### 10.1 Shop packages (subscription)

1. Show packages from `GET /plans` (public: levels, limits, packages on sale with prices). The shop's current state is in `GET /shop/billing`.
2. `POST /shop/billing/subscribe { package: '<code>' }` → `{ subscriptionId, razorpaySubscriptionId, keyId, amount, description, shortUrl }`.
3. Open Checkout:

   ```ts
   new Razorpay({
     key: c.keyId,
     subscription_id: c.razorpaySubscriptionId,
     description: c.description,
     handler: (r) => api('/shop/billing/verify', { method: 'POST', body: JSON.stringify({
       razorpayPaymentId: r.razorpay_payment_id,
       razorpaySubscriptionId: r.razorpay_subscription_id,
       razorpaySignature: r.razorpay_signature,
     }) }),
   }).open();
   ```

4. `POST /shop/billing/verify` answers the new billing state. An **upgrade** starts now; a **downgrade** is shown under `scheduled` and starts at the end of the paid month.
5. Errors: `409 ALREADY_SUBSCRIBED`, `PLAN_UNAVAILABLE`, `CHECKOUT_IN_PROGRESS` (double tap, try again), `CHECKOUT_ALREADY_PAID { package }` (an earlier checkout was paid after all), `PAYMENT_INVALID`, `503 PAYMENTS_UNAVAILABLE`.
6. Cancel renewal: `POST /shop/billing/cancel` (runs to the end of the paid month). Payments and invoices: `GET /shop/billing/payments`.

If the user closes the page after paying, Razorpay's webhook still completes it on the server. Re-fetch `GET /shop/billing` when the billing screen opens.

### 10.2 One-time payments (paid events, WhatsApp credit packs)

| Product | Start | Verify |
|---|---|---|
| Event post | `POST /events/{id}/checkout` (draft event) | `POST /events/{id}/checkout/verify` → the event goes live |
| WhatsApp credits | `POST /shop/whatsapp/recharge { pack }` | `POST /shop/whatsapp/recharge/verify` → credits added |

Start returns `{ paymentId, razorpayOrderId, keyId, amount, currency: 'INR', description }`. Open Checkout with `key: keyId, order_id: razorpayOrderId, amount, currency`, and in `handler` send `{ razorpayOrderId: r.razorpay_order_id, razorpayPaymentId: r.razorpay_payment_id, razorpaySignature: r.razorpay_signature }` to the verify route. The event verify answers the live event; the WhatsApp verify answers the new credit state. Event price: `GET /events/pricing`; pack prices: `GET /shop/whatsapp/packs`.

### 10.3 Invoices

`GET /shop/billing/payments/{id}/invoice` and `GET /events/payments/{paymentId}/invoice` return a **printable HTML page** and need the Bearer token, so a plain link won't work. Fetch it with the token, then open it as a blob:

```ts
const html = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } }).then((r) => r.text());
window.open(URL.createObjectURL(new Blob([html], { type: 'text/html' })));
```

---

## 11. Notifications and push

- **Bell:** `GET /notifications` (cursor paged, with the unread count), `GET /notifications/unread-count` (badge; poll gently, e.g. every 60 s while visible), `POST /notifications/read { ids }` or `{ all: true }`. Works for every role, including admins.
- **Web push (Firebase Cloud Messaging):** after the user allows notifications, get the FCM token and `POST /notifications/push-tokens { token, device? }`. On logout or when push is turned off, `POST /notifications/push-tokens/remove { token }` **before** calling logout.
- **Offer notifications:** `PATCH /me/profile { notifyOffers }` turns them all off; `PATCH /shops/{shopId}/follow { muted }` mutes one shop.

---

## 12. Rules the UI must follow, by feature

The server enforces all of these. Reflecting them in the UI avoids dead ends.

### 12.1 Shop wizard and status (S-02, S-03)
- Steps: `POST /shop` (basics, creates the shop) → `PUT /shop/location` → `PUT /shop/photos` → `PUT /shop/contact` (timings + WhatsApp) → `POST /shop/publish`. The same `PUT`s edit the profile later (not while `suspended`, `SHOP_SUSPENDED`).
- **Photos are optional.** Publishing needs name, category, location, timings and WhatsApp. `statusCard.missing` lists what is missing; publish answers `422 SHOP_INCOMPLETE { missing }` otherwise. (Some summaries in the reference still say the shop-front photo is required; it isn't.)
- Location: map pin anywhere in India (`OUTSIDE_SERVICE_AREA` otherwise) and a real pincode (`VALIDATION_FAILED` on `pincode`, "Unknown PIN code").
- Status: `setting_up → going_live → live`; `live ↔ paused`; any → `suspended`. After publish the shop goes live **about 1 hour later** (`statusCard.goLiveAt`). Show that time; edits don't restart the timer.

### 12.2 Packages and limits (S-04)
- One package per shop: a level (`free | starter | basic | premium`, `starter` is shown as "5 posts"), plus or minus Appointments and Delivery. All limits come from `GET /shop/billing`, so don't hard-code them.
- `PLAN_LIMIT_REACHED { resource, limit, plan, package }` → show the upgrade prompt.
- Free shops can't publish offers. Orders and store items need a package **with Delivery** and delivery switched on (`ITEMS_NEED_ORDERS { reason: 'addon' | 'delivery_off' }`). Some older summaries say "Delivery add-on": it now means "a package that includes Delivery".

### 12.3 Offers and coupons (S-07 – S-09, S-13, U-14)
- Every offer has **1 to 3 photos** (`OFFER_IMAGE_REQUIRED`); the first is the cover. Create saves a draft; `publish`, `pause` and `end` move it. The offer limit is checked on publish or resume.
- Once a coupon has been claimed, the offer's discount, terms and dates are locked (`OFFER_LOCKED`) and the coupon limit can only go up.
- Customer: `POST /coupons/{couponId}/claim` → wallet `GET /me/coupons`; show `code` and a QR made from `qrToken`. Errors: `COUPON_SOLD_OUT`, `ALREADY_CLAIMED`, `COUPON_UNAVAILABLE`, `OWN_SHOP_COUPON`.
- Shop: scan or type → `POST /shop/redeem/preview { code }` (shows the coupon) → `POST /shop/redeem` to confirm. `ALREADY_REDEEMED { redeemedAt }`, `NOT_YOUR_COUPON`, `COUPON_EXPIRED`.

### 12.4 Likes and follows (U-12, U-29)
- `PUT`/`DELETE /offers/{id}/like` and `/events/{id}/like`; `POST`/`DELETE /shops/{shopId}/follow`. All are idempotent, so optimistic UI is safe. Owners can't like their own shop's offers (`FORBIDDEN`).
- Saves (U-39): `PUT`/`DELETE /offers/{id}/save` and `/shops/{shopId}/save` answer `{ saved }` (idempotent; only live offers and shops; `SAVE_LIMIT_REACHED { kind, limit }` past 500). The private lists: `GET /me/saved/offers?page=` and `/me/saved/shops?page=` (20 a page, `hasMore`). Ended offers come with `available: false`, paused shops with `isLive: false`: show them greyed with Remove.

### 12.5 Orders (U-16, U-17, S-11, S-12)
- Home delivery only, **cash on delivery**, one shop per cart. The shop page's `delivery` block has the radius, hours, fee, minimum order and free-delivery threshold.
- `POST /orders` errors to handle: `OUTSIDE_DELIVERY_AREA`, `NOT_DELIVERING_NOW`, `BELOW_MIN_ORDER`, `ITEM_UNAVAILABLE { itemIds }`, `PRICE_CHANGED { subtotal, deliveryFee, total }` (show the new total and ask again), `ADDRESS_INCOMPLETE`, `PHONE_REQUIRED` (send `contactPhone`), `ORDER_TOO_LARGE`, `OWN_SHOP_ORDER`.
- Status path: `placed → accepted → preparing → out_for_delivery → delivered`; `placed | accepted → rejected | cancelled` (reject and cancel need a reason). The shop's order detail has `nextStatuses`, so show only those buttons (`POST /shop/orders/{id}/status { status, reason? }`). Customers can cancel only before the shop accepts.

### 12.6 Appointments, token system (U-35 – U-37, S-21 – S-23)
- Public: `GET /browse/shops/{slug}/appointments` (sessions with tokens left, bookable days). The shop page's `takesAppointments` says whether to show "Book appointment".
- Customers see a **time window** (`window.from`–`window.to`), never an exact time. At most 2 active tokens per shop per day and 3 upcoming per shop (`APPOINTMENT_LIMIT { limit, scope }`). Also `SESSION_FULL`, `SESSION_UNAVAILABLE`, `APPOINTMENTS_UNAVAILABLE { reason }`, `OWN_SHOP_APPOINTMENT`.
- Shop board: `GET /shop/appointments?date=` with exact times and phones; status `pending → confirmed | rejected | cancelled`, `confirmed → completed | no_show | cancelled`; walk-ins; close or reopen a session or day.

### 12.7 Paid local events (U-30 – U-33)
- Create draft (`POST /events`, 1–3 photos) → pay (section 10.2) → live until it ends. Only the poster sees drafts (`GET /events/mine`).
- After payment, date, time and place can't change (`EVENT_LOCKED { fields }`). Deleting gives no refund, so warn before deleting.

### 12.8 Videos (YouTube only) (U-24 – U-27, S-20)
- Adsapp never hosts video files. Users paste a YouTube Shorts, watch or youtu.be link. `POST /videos/preview` shows title, thumbnail and channel before posting.
- Play with an iframe you build yourself: `https://www.youtube-nocookie.com/embed/<youtubeVideoId>`, **loaded only on tap** (show the thumbnail until then).
- Errors: `VIDEO_LINK_INVALID`, `VIDEO_UNAVAILABLE`, `VIDEO_ALREADY_POSTED`, `VIDEO_POSTING_BLOCKED`, `CREATOR_REQUIRED` (when the creator programme is on, only approved creators post), `VIDEO_NOT_FROM_CHANNEL`.

### 12.9 Creator programme (CR-01 – CR-18)
- Off until the super admin turns it on. The web app learns its state from the API: `GET /me/creator` (application status) and errors like `CREATOR_REQUIRED`. The switches themselves are only in the admin settings.
- Apply: upload 1–3 screenshots (private, section 8.2) → `POST /me/creator/application`. Approved creators get `GET /creator/dashboard` (code, link, points, district rank).
- Creator codes: public check `GET /c/{code}`; new accounts enter one at `POST /me/creator-code` (`CODE_INVALID`, `CODE_ALREADY_USED`, `CODE_WINDOW_CLOSED`, `CODE_ENTRY_LOCKED`). Coins: `GET /me/coins`; they arrive once the account has a verified phone.

### 12.10 Area banners (U-04, S-24)
- Premium packages only. 1600×600 image (`area_banner` upload), optional linked offer, at most 30 days. Each add or edit goes to admin review (`pending_review`). Show the status; editing a paused, removed or ended banner gives `BANNER_STATE_INVALID`.

### 12.11 WhatsApp order alerts (S-25)
- `GET /shop/whatsapp` shows the alert number, on/off, credits and why alerts are paused. Verify the number (`POST /shop/whatsapp/number` → `/number/verify`) before switching on (`WHATSAPP_NUMBER_NOT_VERIFIED`). Credits come monthly with Delivery packages, or from packs (section 10.2).

### 12.12 Reports, support, profile, account deletion
- Report a shop, offer, coupon, item, event, video or reel request: `POST /reports { targetType, targetId, reason, note?, photo? }` (the reason must fit the target). `ALREADY_REPORTED { retryAfter }`, `REPORTING_DISABLED`.
- Support tickets: `/tickets`. Profile: `/me/profile`; changing phone or email takes a code (`/me/contact/otp` → `/me/contact/verify`; `PHONE_IN_USE`, `EMAIL_IN_USE`). Saved locations: `/me/locations` (max 10, `LOCATION_LIMIT_REACHED`).
- Delete account: `POST /me/delete/otp` → `POST /me/delete` (logs out everywhere). Shop owners get `ACCOUNT_DELETE_BLOCKED` while their shop exists.

### 12.13 Admin panel
- Each admin route lists the roles allowed; hide what the role can't use. "Request only" actions by admin or manager (refunds, extensions, cancellations) create an **approval request** for the super admin instead of acting at once. These routes answer `{ status: 'done' | 'requested', approvalId }`; on `requested` show "Sent to the super admin for approval". The super admin decides at `/admin/approvals`.
- Admin accounts: a role manages only roles below it. `GET /admin/accounts` returns the roles the caller may assign.
- Every change is in the activity log (`GET /admin/activity-log`).

---

## 13. Endpoint index

All 255 endpoints, grouped the way the apps use them. Click a path for its full request and response.

Legend: 🌐 public · 🔒 logged-in customer/owner · 🏪 shop dashboard · 🛡️ admin panel

### Health

| Method | Path | Who | What |
|---|---|---|---|
| GET | [`/health`](#get-health) | 🌐 |  |

### Auth (login, sign-up, sessions)

| Method | Path | Who | What |
|---|---|---|---|
| POST | [`/auth/otp/send`](#post-auth-otp-send) | 🌐 | Send a login OTP by WhatsApp or email |
| POST | [`/auth/otp/verify`](#post-auth-otp-verify) | 🌐 | Verify the OTP and log in |
| POST | [`/auth/google`](#post-auth-google) | 🌐 | Continue with Google |
| POST | [`/auth/refresh`](#post-auth-refresh) | 🌐 | New access token from the refresh cookie |
| POST | [`/auth/logout`](#post-auth-logout) | 🌐 |  |
| GET | [`/auth/me`](#get-auth-me) | 🔒 any | The logged-in user |
| POST | [`/auth/owner/signup/phone`](#post-auth-owner-signup-phone) | 🌐 | Step 1: check the phone and send a WhatsApp OTP |
| POST | [`/auth/owner/signup/phone/verify`](#post-auth-owner-signup-phone-verify) | 🌐 | Step 2: verify the phone OTP; returns a sign-up token |
| POST | [`/auth/owner/signup/email`](#post-auth-owner-signup-email) | 🌐 | Step 3: check the email and send an email OTP |
| POST | [`/auth/owner/signup/email/verify`](#post-auth-owner-signup-email-verify) | 🌐 | Step 4: verify the email OTP, create the owner account and log in |
| POST | [`/auth/staff/login`](#post-auth-staff-login) | 🌐 | Log in with the staff login ID and password |
| POST | [`/auth/staff/password`](#post-auth-staff-password) | 🔒 staff | Change my staff password |
| POST | [`/auth/staff/refresh`](#post-auth-staff-refresh) | 🌐 | New access token from the staff refresh cookie |
| POST | [`/auth/staff/logout`](#post-auth-staff-logout) | 🌐 |  |
| POST | [`/auth/admin/login`](#post-auth-admin-login) | 🌐 | Step 1: email + password; emails an OTP |
| POST | [`/auth/admin/login/verify`](#post-auth-admin-login-verify) | 🌐 | Step 2: verify the OTP; sets the admin refresh cookie |
| POST | [`/auth/admin/refresh`](#post-auth-admin-refresh) | 🌐 | New access token from the admin refresh cookie |
| POST | [`/auth/admin/logout`](#post-auth-admin-logout) | 🌐 |  |
| POST | [`/auth/admin/setup-password`](#post-auth-admin-setup-password) | 🌐 | Set the admin password from an invite or reset link |

### Public browsing (no login)

| Method | Path | Who | What |
|---|---|---|---|
| GET | [`/browse/feed`](#get-browse-feed) | 🌐🔑 | Offers and coupons near a location (U-05, U-07, U-34) |
| GET | [`/browse/events`](#get-browse-events) | 🌐🔑 | Local events near a location (U-30) |
| GET | [`/browse/events/{id}`](#get-browse-events-id) | 🌐🔑 | A shared event (U-19, U-30) |
| GET | [`/browse/shops`](#get-browse-shops) | 🌐 | Live shops near a location, for the list and the map (U-06) |
| GET | [`/browse/banners`](#get-browse-banners) | 🌐 | Area banners to show first (U-04) |
| GET | [`/browse/shops/{slug}`](#get-browse-shops-slug) | 🌐🔑 | Public shop page (U-08, U-09); shared links open it (U-19) |
| GET | [`/browse/shops/{slug}/items`](#get-browse-shops-slug-items) | 🌐 | More of a shop's items, 50 a page (U-09, LIM-15) |
| GET | [`/browse/offers/{id}`](#get-browse-offers-id) | 🌐🔑 | A shared offer (U-19) |
| GET | [`/browse/shops/{slug}/appointments`](#get-browse-shops-slug-appointments) | 🌐 | Sessions for a day with tokens left, the days that can be booked, "open till" |
| GET | [`/browse/videos`](#get-browse-videos) | 🌐 | Videos in the radius: popular (creator points), nearest or newest; 20 per page |
| GET | [`/browse/videos/{id}`](#get-browse-videos-id) | 🌐 |  |
| GET | [`/browse/shops/{slug}/videos`](#get-browse-shops-slug-videos) | 🌐 | Videos tagged to a shop, newest first |
| GET | [`/categories`](#get-categories) | 🌐 | Active shop categories, in display order |
| GET | [`/browse/places`](#get-browse-places) | 🌐 | Places to browse: pincodes with live shops, near a location or by name / pincode |
| GET | [`/plans`](#get-plans) | 🌐 | Plan levels with their limits, and the packages on sale with prices |

### End-user features

| Method | Path | Who | What |
|---|---|---|---|
| POST | [`/track`](#post-track) | 🌐🔑 | Record a shop visit, offer view, coupon tap or item tap |
| PUT | [`/offers/{id}/like`](#put-offers-id-like) | 🔒 user,owner | Like an offer (no-op if already liked) |
| DELETE | [`/offers/{id}/like`](#delete-offers-id-like) | 🔒 user,owner | Take back a like (no-op if not liked) |
| PUT | [`/events/{id}/like`](#put-events-id-like) | 🔒 user,owner | Like an event (no-op if already liked) |
| DELETE | [`/events/{id}/like`](#delete-events-id-like) | 🔒 user,owner | Take back a like on an event (no-op if not liked) |
| POST | [`/coupons/{couponId}/claim`](#post-coupons-couponid-claim) | 🔒 user,owner | Get a coupon: one per person, while it lasts |
| GET | [`/me/coupons`](#get-me-coupons) | 🔒 user,owner | Coupon wallet: active (default), redeemed or expired |
| GET | [`/me/profile`](#get-me-profile) | 🔒 user,owner | Name, phone, email, notification setting |
| PATCH | [`/me/profile`](#patch-me-profile) | 🔒 user,owner | Change the name or the offer notifications setting |
| POST | [`/me/contact/otp`](#post-me-contact-otp) | 🔒 user,owner | Add or change phone/email, step 1: send a code to the new one |
| POST | [`/me/contact/verify`](#post-me-contact-verify) | 🔒 user,owner | Step 2: verify the code; the new phone/email replaces the old one |
| GET | [`/me/locations`](#get-me-locations) | 🔒 user,owner | Saved locations, default first |
| POST | [`/me/locations`](#post-me-locations) | 🔒 user,owner | Save a location (max 10). The first one is the default |
| PUT | [`/me/locations/{id}`](#put-me-locations-id) | 🔒 user,owner | Edit a saved location (isDefault: true makes it the default) |
| DELETE | [`/me/locations/{id}`](#delete-me-locations-id) | 🔒 user,owner | Delete a saved location |
| GET | [`/me/following`](#get-me-following) | 🔒 user,owner | Followed shops (U-12) |
| POST | [`/me/delete/otp`](#post-me-delete-otp) | 🔒 user,owner | Delete account, step 1: a code to your own phone or email |
| POST | [`/me/delete`](#post-me-delete) | 🔒 user,owner | Delete account, step 2: removes personal data and logs out everywhere (U-20) |
| POST | [`/shops/{shopId}/follow`](#post-shops-shopid-follow) | 🔒 user,owner | Follow (no-op if already following) |
| PATCH | [`/shops/{shopId}/follow`](#patch-shops-shopid-follow) | 🔒 user,owner | Mute or unmute this shop's offer notifications |
| DELETE | [`/shops/{shopId}/follow`](#delete-shops-shopid-follow) | 🔒 user,owner | Unfollow (no-op if not following) |
| GET | [`/notifications`](#get-notifications) | 🔒 user,owner,staff,super_admin,admin,manager,support | Notifications, newest first, with the unread count |
| GET | [`/notifications/unread-count`](#get-notifications-unread-count) | 🔒 user,owner,staff,super_admin,admin,manager,support | Badge count for the bell |
| POST | [`/notifications/read`](#post-notifications-read) | 🔒 user,owner,staff,super_admin,admin,manager,support | Mark some ({ ids }) or all ({ all: true }) as read |
| POST | [`/notifications/push-tokens`](#post-notifications-push-tokens) | 🔒 user,owner,staff,super_admin,admin,manager,support | Save this browser's FCM token (after the user allows notifications) |
| POST | [`/notifications/push-tokens/remove`](#post-notifications-push-tokens-remove) | 🔒 user,owner,staff,super_admin,admin,manager,support | Forget a push token (logout, or push turned off) |
| POST | [`/orders`](#post-orders) | 🔒 user,owner | Place a home-delivery order (cash on delivery) |
| GET | [`/me/orders`](#get-me-orders) | 🔒 user,owner | My orders, newest first (active or past) |
| GET | [`/me/orders/{id}`](#get-me-orders-id) | 🔒 user,owner | Order detail with the status timeline |
| POST | [`/me/orders/{id}/cancel`](#post-me-orders-id-cancel) | 🔒 user,owner | Cancel, only before the shop accepts |
| POST | [`/appointments`](#post-appointments) | 🔒 user,owner | Book a token in a session |
| GET | [`/me/appointments`](#get-me-appointments) | 🔒 user,owner | My bookings: upcoming (soonest first) or past (newest first) |
| GET | [`/me/appointments/{id}`](#get-me-appointments-id) | 🔒 user,owner |  |
| POST | [`/me/appointments/{id}/cancel`](#post-me-appointments-id-cancel) | 🔒 user,owner | Cancel, until the token’s time |
| POST | [`/events/uploads`](#post-events-uploads) | 🔒 user,owner | Pre-signed URL for one event photo |
| POST | [`/events/uploads/confirm`](#post-events-uploads-confirm) | 🔒 user,owner | Check and prepare an uploaded event photo |
| POST | [`/events`](#post-events) | 🔒 user,owner | Start an event (saved as a draft until paid) |
| GET | [`/events/mine`](#get-events-mine) | 🔒 user,owner | My events (U-32), newest first |
| GET | [`/events/mine/{id}`](#get-events-mine-id) | 🔒 user,owner | One of my events |
| PUT | [`/events/{id}`](#put-events-id) | 🔒 user,owner | Edit an event |
| DELETE | [`/events/{id}`](#delete-events-id) | 🔒 user,owner | Delete an event (no refund) |
| GET | [`/events/pricing`](#get-events-pricing) | 🌐 | Event post price (incl. GST) and the longest an event can run |
| POST | [`/events/{id}/checkout`](#post-events-id-checkout) | 🔒 user,owner | Start paying for a draft event |
| POST | [`/events/{id}/checkout/verify`](#post-events-id-checkout-verify) | 🔒 user,owner | Confirm the payment: the event goes live |
| GET | [`/events/payments/{paymentId}/invoice`](#get-events-payments-paymentid-invoice) | 🔒 user,owner | The GST invoice of an event payment, as a printable page |
| POST | [`/videos/preview`](#post-videos-preview) | 🔒 user,owner | Check a YouTube Shorts link: title, thumbnail, channel |
| POST | [`/videos`](#post-videos) | 🔒 user,owner | Post a video (a reel, once the creator programme is on) |
| GET | [`/videos/mine`](#get-videos-mine) | 🔒 user,owner | My videos with their status, and whether I may post now |
| PUT | [`/videos/{id}`](#put-videos-id) | 🔒 user,owner | Edit caption, place, shop tag or Paid partnership (not the link) |
| DELETE | [`/videos/{id}`](#delete-videos-id) | 🔒 user,owner |  |
| POST | [`/reports`](#post-reports) | 🔒 user,owner | Report a shop, offer, coupon or item |
| POST | [`/reports/uploads`](#post-reports-uploads) | 🔒 user,owner | Pre-signed upload for the optional photo |
| POST | [`/reports/uploads/confirm`](#post-reports-uploads-confirm) | 🔒 user,owner | Check and prepare the uploaded photo; send the returned key as `photo` |
| GET | [`/tickets`](#get-tickets) | 🔒 user,owner | My tickets, most recently updated first |
| POST | [`/tickets`](#post-tickets) | 🔒 user,owner | Raise a ticket (an owner’s is linked to their shop) |
| GET | [`/tickets/{id}`](#get-tickets-id) | 🔒 user,owner | A ticket with its messages |
| POST | [`/tickets/{id}/messages`](#post-tickets-id-messages) | 🔒 user,owner | Add a message (re-opens a resolved ticket) |
| GET | [`/me/creator-code`](#get-me-creator-code) | 🔒 user | Can I still enter a code (until when), and a bonus waiting for a phone |
| POST | [`/me/creator-code`](#post-me-creator-code) | 🔒 user | Use a creator code (new accounts only); coins now, or once a phone is verified |
| GET | [`/me/coins`](#get-me-coins) | 🔒 user | Coins balance, its value, history and a waiting bonus |
| GET | [`/c/{code}`](#get-c-code) | 🌐 | Is this creator code valid; the creator’s name and the coins it gives |
| GET | [`/me/creator`](#get-me-creator) | 🔒 user | Where I stand: none, pending, approved, rejected, revoked, blocked |
| POST | [`/me/creator/uploads`](#post-me-creator-uploads) | 🔒 user | A private upload URL for one YouTube Studio screenshot |
| POST | [`/me/creator/application`](#post-me-creator-application) | 🔒 user | Apply: channel, subscribers, 1–3 screenshots, home pincode, categories, bio |
| DELETE | [`/me/creator/application`](#delete-me-creator-application) | 🔒 user | Withdraw the waiting application |
| GET | [`/creator/dashboard`](#get-creator-dashboard) | 🔒 user | Code and link, points, rank in my district, code sign-ups, daily chart, live reels |
| PUT | [`/creator/profile`](#put-creator-profile) | 🔒 user | Bio, home pincode and categories (the channel changes through support) |
| GET | [`/creators/{id}`](#get-creators-id) | 🌐 |  |
| GET | [`/creators/{id}/videos`](#get-creators-id-videos) | 🌐 | The creator’s live reels, newest first |
| GET | [`/creator/reel-requests`](#get-creator-reel-requests) | 🔒 user | Open requests of live shops in the radius, nearest first |
| POST | [`/creator/reel-requests/{id}/view`](#post-creator-reel-requests-id-view) | 🔒 user | Opened a request (counted once a day) |
| POST | [`/creator/reel-requests/{id}/contact`](#post-creator-reel-requests-id-contact) | 🔒 user | Tapped Call or WhatsApp (counted once a day) |

### Shop dashboard (owner and staff)

| Method | Path | Who | What |
|---|---|---|---|
| GET | [`/shop`](#get-shop) | 🏪 shop.view | The shop, with its status card (dashboard, wizard preview) |
| POST | [`/shop`](#post-shop) | 🔒 owner | Wizard step 1 (Basics): create the shop |
| GET | [`/shop/status`](#get-shop-status) | 🏪 shop.view | The status card (S-03) |
| PUT | [`/shop/basics`](#put-shop-basics) | 🏪 shop.profile (owner) | Wizard step 1 (Basics): name, category, description, logo |
| PUT | [`/shop/location`](#put-shop-location) | 🏪 shop.profile (owner) | Wizard step 2 (Location): map pin and address |
| PUT | [`/shop/photos`](#put-shop-photos) | 🏪 shop.profile (owner) | Wizard step 3 (Photos): shop-front photo (required), banner, gallery |
| PUT | [`/shop/contact`](#put-shop-contact) | 🏪 shop.profile (owner) | Wizard step 4 (Timings and contact) |
| GET | [`/shop/delivery`](#get-shop-delivery) | 🏪 shop.profile (owner) | Delivery add-on status and delivery settings |
| PUT | [`/shop/delivery`](#put-shop-delivery) | 🏪 shop.profile (owner) | Save delivery settings (only with an active Delivery add-on) |
| POST | [`/shop/uploads`](#post-shop-uploads) | 🏪 shop.profile (owner) | Get a pre-signed URL to upload a shop image |
| POST | [`/shop/uploads/confirm`](#post-shop-uploads-confirm) | 🏪 shop.profile (owner) | Check and prepare an uploaded shop image |
| POST | [`/shop/publish`](#post-shop-publish) | 🏪 shop.profile (owner) | Wizard step 6: "Publish my shop" |
| GET | [`/shop/staff`](#get-shop-staff) | 🏪 shop.staff (owner) | Staff logins and the plan limit |
| POST | [`/shop/staff`](#post-shop-staff) | 🏪 shop.staff (owner) | Create a staff login |
| POST | [`/shop/staff/{staffId}/reset-password`](#post-shop-staff-staffid-reset-password) | 🏪 shop.staff (owner) | New temporary password (forgotten password) |
| DELETE | [`/shop/staff/{staffId}`](#delete-shop-staff-staffid) | 🏪 shop.staff (owner) | Remove a staff login; their access ends at once |
| GET | [`/shop/items`](#get-shop-items) | 🏪 shop.catalog | Items, hidden ones too; offer items first; 50 per page |
| POST | [`/shop/items`](#post-shop-items) | 🏪 shop.catalog | Add an item (shops that take orders only) |
| PUT | [`/shop/items/{id}`](#put-shop-items-id) | 🏪 shop.catalog | Replace an item (edit, hide with isHidden, in stock on/off) |
| POST | [`/shop/items/import`](#post-shop-items-import) | 🏪 shop.catalog | Bulk add items (CSV parsed in the browser), up to 200 rows; all or nothing |
| POST | [`/shop/catalog/uploads`](#post-shop-catalog-uploads) | 🏪 shop.catalog | Pre-signed URL for an item photo or an offer photo (kind poster, 1 to 3 per offer) |
| POST | [`/shop/catalog/uploads/confirm`](#post-shop-catalog-uploads-confirm) | 🏪 shop.catalog | Check and prepare an uploaded item or offer photo |
| GET | [`/shop/offers`](#get-shop-offers) | 🏪 shop.catalog | Offers with their state and coupon, 50 per page |
| GET | `/shop/offers/{id}` | 🏪 shop.catalog | One offer with its state, coupon and linked items (edit screen; NOT_FOUND for another shop's or a purged post). Added 15 Dec 2026 |
| POST | [`/shop/offers`](#post-shop-offers) | 🏪 shop.catalog | Create an offer (as a draft). Needs a paid plan |
| PUT | [`/shop/offers/{id}`](#put-shop-offers-id) | 🏪 shop.catalog | Edit an offer |
| POST | [`/shop/offers/{id}/publish`](#post-shop-offers-id-publish) | 🏪 shop.catalog | Publish (draft or paused → active) |
| POST | [`/shop/offers/{id}/pause`](#post-shop-offers-id-pause) | 🏪 shop.catalog | Pause a published offer |
| POST | [`/shop/offers/{id}/end`](#post-shop-offers-id-end) | 🏪 shop.catalog | End the offer for good (claimed coupons stay valid) |
| PUT | [`/shop/offers/{id}/coupon`](#put-shop-offers-id-coupon) | 🏪 shop.catalog | Switch the coupon on or change it |
| DELETE | [`/shop/offers/{id}/coupon`](#delete-shop-offers-id-coupon) | 🏪 shop.catalog | Switch the coupon off (claimed coupons stay valid) |
| GET | [`/shop/banners`](#get-shop-banners) | 🏪 shop.profile (owner) | All banners, newest first, with their state and the banners in use / allowed |
| POST | [`/shop/banners`](#post-shop-banners) | 🏪 shop.profile (owner) | Add a banner; it waits for review |
| PUT | [`/shop/banners/{id}`](#put-shop-banners-id) | 🏪 shop.profile (owner) | Change a banner; it goes back to review |
| POST | [`/shop/banners/{id}/end`](#post-shop-banners-id-end) | 🏪 shop.profile (owner) | Stop showing the banner now (frees its slot) |
| POST | [`/shop/redeem/preview`](#post-shop-redeem-preview) | 🏪 shop.redeem | Look up a typed code or scanned QR before confirming |
| POST | [`/shop/redeem`](#post-shop-redeem) | 🏪 shop.redeem | Redeem (one tap). A second try fails with ALREADY_REDEEMED |
| GET | [`/shop/redeem/recent`](#get-shop-redeem-recent) | 🏪 shop.redeem | The last 20 redemptions, and `todayCount` (all since India midnight, added 15 Dec 2026) |
| GET | [`/shop/orders`](#get-shop-orders) | 🏪 shop.orders | Orders, newest first; filter by status (or `active`, or `in_progress` = active without placed, added 15 Dec 2026) and dates |
| GET | [`/shop/orders/{id}`](#get-shop-orders-id) | 🏪 shop.orders | Order detail: items, customer name and phone, address, timeline |
| POST | [`/shop/orders/{id}/status`](#post-shop-orders-id-status) | 🏪 shop.orders | Accept, reject, preparing, out for delivery, delivered or cancel |
| GET | [`/shop/appointments/settings`](#get-shop-appointments-settings) | 🏪 shop.appointments | Booking settings, weekly sessions and whether customers can book |
| PUT | [`/shop/appointments/settings`](#put-shop-appointments-settings) | 🏪 shop.profile (owner) | Owner: bookings on/off, auto-approve, how far ahead customers can book |
| PUT | [`/shop/appointments/schedule`](#put-shop-appointments-schedule) | 🏪 shop.appointments | Weekly sessions: start, end and minutes per person |
| GET | [`/shop/appointments`](#get-shop-appointments) | 🏪 shop.appointments | A day’s sessions with their tokens (exact times and phones) |
| POST | [`/shop/appointments`](#post-shop-appointments) | 🏪 shop.appointments | Add a walk-in or phone booking (confirmed at once) |
| POST | [`/shop/appointments/{id}/status`](#post-shop-appointments-id-status) | 🏪 shop.appointments | Approve, reject, done, no-show or cancel |
| POST | [`/shop/appointments/close`](#post-shop-appointments-close) | 🏪 shop.appointments | Close a session, or the whole day (leave out sessionStart) |
| POST | [`/shop/appointments/reopen`](#post-shop-appointments-reopen) | 🏪 shop.appointments | Open a closed session or day again (cancelled tokens stay cancelled) |
| GET | [`/shop/insights`](#get-shop-insights) | 🏪 shop.insights (owner) | Daily charts: followers, visitors, coupon clicks, item clicks, buyers… |
| GET | [`/shop/insights/offers`](#get-shop-insights-offers) | 🏪 shop.insights (owner) | Per-offer totals: views, coupon clicks, claims, redemptions, orders |
| GET | [`/shop/insights/offers/{id}`](#get-shop-insights-offers-id) | 🏪 shop.insights (owner) | One offer's daily charts |
| GET | [`/shop/billing`](#get-shop-billing) | 🏪 shop.billing (owner) | Current package (level, Delivery, Appointments), subscription and limits used |
| POST | [`/shop/billing/subscribe`](#post-shop-billing-subscribe) | 🏪 shop.billing (owner) | Buy or switch to a package: returns what Razorpay Checkout needs |
| POST | [`/shop/billing/verify`](#post-shop-billing-verify) | 🏪 shop.billing (owner) | Confirm Razorpay Checkout's payment; the package starts now |
| POST | [`/shop/billing/cancel`](#post-shop-billing-cancel) | 🏪 shop.billing (owner) | Stop renewing the package; it runs to the end of the paid month |
| GET | [`/shop/billing/payments`](#get-shop-billing-payments) | 🏪 shop.billing (owner) | Payments with their GST invoice numbers, newest first |
| GET | [`/shop/billing/payments/{id}/invoice`](#get-shop-billing-payments-id-invoice) | 🏪 shop.billing (owner) | The GST invoice as a printable HTML page |
| GET | [`/shop/whatsapp`](#get-shop-whatsapp) | 🏪 shop.profile (owner) | Alert number, on/off, credits left and why alerts are paused |
| PUT | [`/shop/whatsapp`](#put-shop-whatsapp) | 🏪 shop.profile (owner) | Switch order alerts on or off |
| POST | [`/shop/whatsapp/number`](#post-shop-whatsapp-number) | 🏪 shop.profile (owner) | Send a code to the alert number on WhatsApp |
| POST | [`/shop/whatsapp/number/verify`](#post-shop-whatsapp-number-verify) | 🏪 shop.profile (owner) | Check the code: the number gets order alerts and alerts switch on |
| GET | [`/shop/whatsapp/history`](#get-shop-whatsapp-history) | 🏪 shop.billing (owner) | Credit history, newest first (30 a page) |
| GET | [`/shop/whatsapp/packs`](#get-shop-whatsapp-packs) | 🏪 shop.billing (owner) | Credit packs on sale, with prices incl. GST |
| POST | [`/shop/whatsapp/recharge`](#post-shop-whatsapp-recharge) | 🏪 shop.billing (owner) | Buy a credit pack: returns what Razorpay Checkout needs |
| POST | [`/shop/whatsapp/recharge/verify`](#post-shop-whatsapp-recharge-verify) | 🏪 shop.billing (owner) | Confirm the payment: the credits are added |
| GET | [`/shop/videos`](#get-shop-videos) | 🏪 shop.profile (owner) |  |
| POST | [`/shop/videos`](#post-shop-videos) | 🏪 shop.profile (owner) | Add a YouTube Shorts link; placed at the shop’s pin |
| PATCH | [`/shop/videos/{id}`](#patch-shop-videos-id) | 🏪 shop.profile (owner) | Edit the caption, or hide / show it (showing takes a plan slot) |
| DELETE | [`/shop/videos/{id}`](#delete-shop-videos-id) | 🏪 shop.profile (owner) |  |
| POST | [`/shop/reel-requests/uploads`](#post-shop-reel-requests-uploads) | 🏪 shop.profile (owner) |  |
| POST | [`/shop/reel-requests/uploads/confirm`](#post-shop-reel-requests-uploads-confirm) | 🏪 shop.profile (owner) | Check and prepare an uploaded photo |
| GET | [`/shop/reel-requests`](#get-shop-reel-requests) | 🏪 shop.profile (owner) | My requests with views and Call / WhatsApp taps |
| POST | [`/shop/reel-requests`](#post-shop-reel-requests) | 🏪 shop.profile (owner) | Ask nearby creators for a reel (free; Adsapp isn’t part of the deal) |
| PUT | [`/shop/reel-requests/{id}`](#put-shop-reel-requests-id) | 🏪 shop.profile (owner) |  |
| DELETE | [`/shop/reel-requests/{id}`](#delete-shop-reel-requests-id) | 🏪 shop.profile (owner) |  |
| POST | [`/shop/reel-requests/{id}/close`](#post-shop-reel-requests-id-close) | 🏪 shop.profile (owner) |  |

### Admin panel

| Method | Path | Who | What |
|---|---|---|---|
| GET | [`/admin/overview`](#get-admin-overview) | 🛡️ super_admin,admin,manager,support | Dashboard numbers: shops, subscriptions, revenue, orders, coupons, tickets, reports |
| GET | [`/admin/lookup`](#get-admin-lookup) | 🛡️ super_admin,admin,manager,support | Find orders, coupons and users by order number, coupon code, phone, email or id |
| GET | [`/admin/accounts`](#get-admin-accounts) | 🛡️ super_admin,admin,manager | Admin accounts below your role, and the roles you can give |
| POST | [`/admin/accounts`](#post-admin-accounts) | 🛡️ super_admin,admin,manager | Invite an admin |
| PATCH | [`/admin/accounts/{id}`](#patch-admin-accounts-id) | 🛡️ super_admin,admin,manager | Change the name or role (only accounts and roles below your own) |
| POST | [`/admin/accounts/{id}/disable`](#post-admin-accounts-id-disable) | 🛡️ super_admin,admin,manager | Disable: the admin is logged out at once and cannot log in |
| POST | [`/admin/accounts/{id}/enable`](#post-admin-accounts-id-enable) | 🛡️ super_admin,admin,manager | Enable a disabled admin |
| POST | [`/admin/accounts/{id}/setup-link`](#post-admin-accounts-id-setup-link) | 🛡️ super_admin,admin,manager | Resend the invite, or send a password-reset link |
| GET | [`/admin/activity-log`](#get-admin-activity-log) | 🛡️ super_admin,admin,manager,support | Who did what, when |
| GET | [`/admin/shops`](#get-admin-shops) | 🛡️ super_admin,admin,manager,support | Search and filter shops by name, owner contact, status, plan, pincode, district, state, category; pincodeSuspect=true lists shops whose pin is far from their pincode |
| GET | [`/admin/shops/new`](#get-admin-shops-new) | 🛡️ super_admin,admin,manager,support | Waiting to go live (first), live in the last 7 days |
| GET | [`/admin/shops/{id}`](#get-admin-shops-id) | 🛡️ super_admin,admin,manager,support | Shop profile, subscriptions and counts |
| PATCH | [`/admin/shops/{id}`](#patch-admin-shops-id) | 🛡️ super_admin,admin,manager,support | Edit the shop's details on the owner's request (logged) |
| POST | [`/admin/shops/{id}/pause`](#post-admin-shops-id-pause) | 🛡️ super_admin,admin,manager | Pause with a reason; the owner is told |
| POST | [`/admin/shops/{id}/suspend`](#post-admin-shops-id-suspend) | 🛡️ super_admin,admin,manager | Suspend (fraud, banned items) with a reason |
| POST | [`/admin/shops/{id}/restore`](#post-admin-shops-id-restore) | 🛡️ super_admin,admin,manager | Restore a paused or suspended shop (live at once if it was published) |
| GET | [`/admin/users`](#get-admin-users) | 🛡️ super_admin,admin,manager,support | Search users by name, phone or email |
| GET | [`/admin/users/{id}`](#get-admin-users-id) | 🛡️ super_admin,admin,manager,support | User with recent orders, coupons and follows |
| POST | [`/admin/users/{id}/block`](#post-admin-users-id-block) | 🛡️ super_admin,admin,manager | Block (logs them out at once) |
| POST | [`/admin/users/{id}/unblock`](#post-admin-users-id-unblock) | 🛡️ super_admin,admin,manager | Unblock |
| POST | [`/admin/users/{id}/delete`](#post-admin-users-id-delete) | 🛡️ super_admin,admin,manager | Delete on the user's request: removes personal data (not shop owners) |
| POST | [`/admin/users/{id}/report-option`](#post-admin-users-id-report-option) | 🛡️ super_admin,admin,manager | Give back (or take away) the report option |
| GET | [`/admin/categories`](#get-admin-categories) | 🛡️ super_admin,admin,manager,support |  |
| POST | [`/admin/categories`](#post-admin-categories) | 🛡️ super_admin,admin,manager |  |
| PUT | [`/admin/categories/{id}`](#put-admin-categories-id) | 🛡️ super_admin,admin,manager |  |
| GET | [`/admin/banners`](#get-admin-banners) | 🛡️ super_admin,admin,manager,support | Banners by status (default: waiting for review, oldest first) |
| GET | [`/admin/banners/{id}`](#get-admin-banners-id) | 🛡️ super_admin,admin,manager,support |  |
| POST | [`/admin/banners/{id}/action`](#post-admin-banners-id-action) | 🛡️ super_admin,admin,manager | Approve, reject, pause, restore or remove |
| GET | [`/admin/moderation/videos`](#get-admin-moderation-videos) | 🛡️ super_admin,admin,manager,support | Reported videos, most reporters first (view=all: every video) |
| GET | [`/admin/moderation/videos/{id}`](#get-admin-moderation-videos-id) | 🛡️ super_admin,admin,manager,support |  |
| PUT | [`/admin/moderation/videos/{id}`](#put-admin-moderation-videos-id) | 🛡️ super_admin,admin,manager | Correct the place or the shop tag |
| POST | [`/admin/moderation/videos/{id}/action`](#post-admin-moderation-videos-id-action) | 🛡️ super_admin,admin,manager | Dismiss reports, hide, restore, remove, or stop / allow the poster posting |
| POST | [`/admin/moderation/reel-requests/{id}/remove`](#post-admin-moderation-reel-requests-id-remove) | 🛡️ super_admin,admin,manager | Remove a request; its open reports are settled and the owner told |
| GET | [`/admin/moderation`](#get-admin-moderation) | 🛡️ super_admin,admin,manager,support | Reports grouped by shop: most reporters first |
| POST | [`/admin/moderation/shops/{shopId}/resolve`](#post-admin-moderation-shops-shopid-resolve) | 🛡️ super_admin,admin,manager,support | Dismiss, warn, remove content, pause, suspend or restore |
| GET | [`/admin/moderation/events`](#get-admin-moderation-events) | 🛡️ super_admin,admin,manager,support | Reported events: most reports first (view=handled: recently resolved) |
| POST | [`/admin/moderation/events/{eventId}/resolve`](#post-admin-moderation-events-eventid-resolve) | 🛡️ super_admin,admin,manager,support | Dismiss, pause, restore or remove an event |
| GET | [`/admin/approvals`](#get-admin-approvals) | 🛡️ super_admin,admin,manager,support | Pending (oldest first), approved or rejected requests |
| POST | [`/admin/approvals/{id}/approve`](#post-admin-approvals-id-approve) | 🛡️ super_admin | Approve: runs the refund, extension, cancellation or removal |
| POST | [`/admin/approvals/{id}/reject`](#post-admin-approvals-id-reject) | 🛡️ super_admin | Reject the request |
| GET | [`/admin/plans`](#get-admin-plans) | 🛡️ super_admin,admin,manager,support | Plans with prices, limits and flags, and the platform settings |
| PATCH | [`/admin/plans/{code}`](#patch-admin-plans-code) | 🛡️ super_admin | Change a plan (super admin) |
| PATCH | [`/admin/packages/{code}`](#patch-admin-packages-code) | 🛡️ super_admin | Change a package: name, monthly price excl. GST, on sale, order (super admin) |
| GET | [`/admin/settings`](#get-admin-settings) | 🛡️ super_admin,admin,manager,support | Delivery add-on and banner slot prices, grace days, notification cap |
| PATCH | [`/admin/settings`](#patch-admin-settings) | 🛡️ super_admin | Change platform settings (super admin) |
| GET | [`/admin/subscriptions`](#get-admin-subscriptions) | 🛡️ super_admin,admin,manager,support | Subscriptions (A-06) |
| POST | [`/admin/subscriptions/grant`](#post-admin-subscriptions-grant) | 🛡️ super_admin | Give a package for N days without Razorpay (super admin) |
| POST | [`/admin/subscriptions/{id}/extend`](#post-admin-subscriptions-id-extend) | 🛡️ super_admin,admin,manager | Extend by N days (super admin; admin/manager: approval request) |
| POST | [`/admin/subscriptions/{id}/cancel`](#post-admin-subscriptions-id-cancel) | 🛡️ super_admin,admin,manager | Cancel now or at period end (super admin; admin/manager: approval request) |
| GET | [`/admin/payments`](#get-admin-payments) | 🛡️ super_admin,admin,manager,support | Every payment (A-07): shop, purpose, amount, GST, method, status |
| POST | [`/admin/payments/{id}/refund`](#post-admin-payments-id-refund) | 🛡️ super_admin,admin,manager | Refund all or part (super admin; admin/manager: approval request) |
| GET | [`/admin/revenue`](#get-admin-revenue) | 🛡️ super_admin,admin,manager,support | Revenue by day, month, plan, district or state (A-08); format=csv to export |
| GET | [`/admin/whatsapp/packs`](#get-admin-whatsapp-packs) | 🛡️ super_admin,admin | Credit packs, on sale or not |
| POST | [`/admin/whatsapp/packs`](#post-admin-whatsapp-packs) | 🛡️ super_admin | Add a credit pack (super admin). Price 0 = not on sale |
| PATCH | [`/admin/whatsapp/packs/{code}`](#patch-admin-whatsapp-packs-code) | 🛡️ super_admin | Change a credit pack (super admin) |
| GET | [`/admin/shops/{id}/whatsapp`](#get-admin-shops-id-whatsapp) | 🛡️ super_admin,admin,manager,support | A shop's WhatsApp alerts, credits and the last 50 changes |
| POST | [`/admin/shops/{id}/whatsapp/adjust`](#post-admin-shops-id-whatsapp-adjust) | 🛡️ super_admin | Add (+) or take (−) bought credits with a reason (super admin) |
| GET | [`/admin/creator-codes/{id}/signups`](#get-admin-creator-codes-id-signups) | 🛡️ super_admin,admin,manager | Sign-ups with a code: time, account, how it signed up, network |
| POST | [`/admin/creator-codes/{id}/signups/void`](#post-admin-creator-codes-id-signups-void) | 🛡️ super_admin,admin,manager | Void chosen sign-ups or a period: coins taken back, accounts told |
| GET | [`/admin/coins`](#get-admin-coins) | 🛡️ super_admin,admin,manager | Coins users hold and what they are worth |
| GET | [`/admin/creators/applications`](#get-admin-creators-applications) | 🛡️ super_admin,admin,manager | Applications by status, oldest first |
| GET | [`/admin/creators/applications/{id}`](#get-admin-creators-applications-id) | 🛡️ super_admin,admin,manager | An application with 5-minute screenshot links and the proposed code |
| POST | [`/admin/creators/applications/{id}/approve`](#post-admin-creators-applications-id-approve) | 🛡️ super_admin,admin,manager | Approve: the creator gets their code; `namePart` overrides its name |
| POST | [`/admin/creators/applications/{id}/reject`](#post-admin-creators-applications-id-reject) | 🛡️ super_admin,admin,manager | Reject with a reason the applicant sees |
| GET | [`/admin/creators`](#get-admin-creators) | 🛡️ super_admin,admin,manager | Creators with code, points, sign-ups (7 and 30 days) and live reels |
| GET | [`/admin/creators/{id}`](#get-admin-creators-id) | 🛡️ super_admin,admin,manager |  |
| POST | [`/admin/creators/{id}/{action}`](#post-admin-creators-id-action) | 🛡️ super_admin,admin,manager | revoke (code stops, reels leave the feed), block (also no re-applying) or restore |
| POST | [`/admin/creators/{id}/code/{action}`](#post-admin-creators-id-code-action) | 🛡️ super_admin,admin,manager | Code off, on, or replace with a new number (the old one stops at once) |
| GET | [`/admin/tickets`](#get-admin-tickets) | 🛡️ super_admin,admin,manager,support | Tickets by status and assignee (me, unassigned or an admin id) |
| GET | [`/admin/tickets/{id}`](#get-admin-tickets-id) | 🛡️ super_admin,admin,manager,support | A ticket with every message, internal notes included |
| PATCH | [`/admin/tickets/{id}`](#patch-admin-tickets-id) | 🛡️ super_admin,admin,manager,support | Change status (open, in progress, resolved) or assignee |
| POST | [`/admin/tickets/{id}/messages`](#post-admin-tickets-id-messages) | 🛡️ super_admin,admin,manager,support | Reply to the customer, or add an internal note (internal: true) |

## 14. Endpoint reference

Types are written in TypeScript notation. `?` = optional field. `// …` comments show validation limits (requests) and formats. Named types such as `Media` or `LatLng` are defined in [Appendix A](#appendix-a-common-types). Money is always **integer paise**.

### Health

#### Tag: health

<a id="get-health"></a>
##### `GET /health`

🌐 **Public** — no login needed.

**Response `200`** — see description.

**Documented errors**

- **503** — A dependency is down

---

### Auth (login, sign-up, sessions)

#### Tag: auth

<a id="post-auth-otp-send"></a>
##### `POST /auth/otp/send`

**Send a login OTP by WhatsApp or email**

🌐 **Public** — no login needed.

Once this IP or network has sent many codes, answers 403 CAPTCHA_REQUIRED { siteKey }: show the Turnstile widget and send the same body again with `captchaToken`.

**Request body**

```ts
{
  channel: "whatsapp";
  phone: string;
  captchaToken?: string;  // 1–2048 chars
}
| {
  channel: "email";
  email: string;
  captchaToken?: string;  // 1–2048 chars
}
```

**Response `200`**

```ts
{
  expiresIn: number;
  resendIn: number;
}
```

---

<a id="post-auth-otp-verify"></a>
##### `POST /auth/otp/verify`

**Verify the OTP and log in**

🌐 **Public** — no login needed.

Creates the account on first login. Sets the refresh cookie.

**Request body**

```ts
{
  channel: "whatsapp";
  phone: string;
  code: string;  // pattern `^\d{6}$`
  consent: true;
}
| {
  channel: "email";
  email: string;
  code: string;  // pattern `^\d{6}$`
  consent: true;
}
```

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

<a id="post-auth-google"></a>
##### `POST /auth/google`

**Continue with Google**

🌐 **Public** — no login needed.

Send the ID token (`credential`) from Google Identity Services. Logs in the account with this Google id or email, or creates one. Sets the refresh cookie.

**Request body**

```ts
{
  idToken: string;  // 20–4096 chars
  consent: true;
}
```

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

<a id="post-auth-refresh"></a>
##### `POST /auth/refresh`

**New access token from the refresh cookie**

🌐 **Public** — no login needed.

Rotates the refresh cookie. Call on app start and after TOKEN_EXPIRED.

**Request body:** none.

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

<a id="post-auth-logout"></a>
##### `POST /auth/logout`

🌐 **Public** — no login needed.

**Request body:** none.

**Response `204`** — no content.

---

<a id="get-auth-me"></a>
##### `GET /auth/me`

**The logged-in user**

🔒 **Login required** — any role.

ACCOUNT_BLOCKED (403) once the account is disabled, even with a valid token.

**Response `200`**

```ts
{
  id: string;
  role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
  name: string | null;
  phone: string | null;
  email: string | null;
}
```

---

#### Tag: auth / owner sign-up

<a id="post-auth-owner-signup-phone"></a>
##### `POST /auth/owner/signup/phone`

**Step 1: check the phone and send a WhatsApp OTP**

🌐 **Public** — no login needed.

Once this IP or network has sent many codes, answers 403 CAPTCHA_REQUIRED { siteKey }: show the Turnstile widget and send the same body again with `captchaToken`.

**Request body**

```ts
{
  phone: string;
  captchaToken?: string;  // 1–2048 chars
}
```

**Response `200`**

```ts
{
  expiresIn: number;
  resendIn: number;
}
```

**Documented errors**

- **409** — ALREADY_REGISTERED

---

<a id="post-auth-owner-signup-phone-verify"></a>
##### `POST /auth/owner/signup/phone/verify`

**Step 2: verify the phone OTP; returns a sign-up token**

🌐 **Public** — no login needed.

**Request body**

```ts
{
  phone: string;
  code: string;  // pattern `^\d{6}$`
}
```

**Response `200`**

```ts
{
  signupToken: string;
  expiresIn: number;
}
```

---

<a id="post-auth-owner-signup-email"></a>
##### `POST /auth/owner/signup/email`

**Step 3: check the email and send an email OTP**

🌐 **Public** — no login needed.

Once this IP or network has sent many codes, answers 403 CAPTCHA_REQUIRED { siteKey }: show the Turnstile widget and send the same body again with `captchaToken`.

**Request body**

```ts
{
  signupToken: string;  // min 1 chars
  email: string;
  captchaToken?: string;  // 1–2048 chars
}
```

**Response `200`**

```ts
{
  expiresIn: number;
  resendIn: number;
}
```

**Documented errors**

- **409** — ALREADY_REGISTERED or EMAIL_IN_USE

---

<a id="post-auth-owner-signup-email-verify"></a>
##### `POST /auth/owner/signup/email/verify`

**Step 4: verify the email OTP, create the owner account and log in**

🌐 **Public** — no login needed.

Sets the refresh cookie. Next: the shop details wizard.

**Request body**

```ts
{
  signupToken: string;  // min 1 chars
  email: string;
  code: string;  // pattern `^\d{6}$`
  consent: true;
}
```

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

#### Tag: auth / staff

<a id="post-auth-staff-login"></a>
##### `POST /auth/staff/login`

**Log in with the staff login ID and password**

🌐 **Public** — no login needed.

With a temporary password (new login or owner reset) this answers PASSWORD_CHANGE_REQUIRED (403): ask for a new password and send the same body again with `newPassword` and `consent: true`. Sets the staff refresh cookie.

**Request body**

```ts
{
  loginId: string;  // 1–100 chars
  password: string;  // 1–256 chars
  newPassword?: string;  // 8–256 chars
  consent?: true;
}
```

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

**Documented errors**

- **401** — INVALID_CREDENTIALS (unknown login ID or wrong password)
- **403** — PASSWORD_CHANGE_REQUIRED, STAFF_DISABLED, ACCOUNT_BLOCKED

---

<a id="post-auth-staff-password"></a>
##### `POST /auth/staff/password`

**Change my staff password**

🔒 **Login required** — roles: `staff`.

Logs out every other device and returns a fresh session.

**Request body**

```ts
{
  currentPassword: string;  // 1–256 chars
  newPassword: string;  // 8–256 chars
}
```

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

<a id="post-auth-staff-refresh"></a>
##### `POST /auth/staff/refresh`

**New access token from the staff refresh cookie**

🌐 **Public** — no login needed.

**Request body:** none.

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

<a id="post-auth-staff-logout"></a>
##### `POST /auth/staff/logout`

🌐 **Public** — no login needed.

**Request body:** none.

**Response `204`** — no content.

---

#### Tag: auth / admin

<a id="post-auth-admin-login"></a>
##### `POST /auth/admin/login`

**Step 1: email + password; emails an OTP**

🌐 **Public** — no login needed.

**Request body**

```ts
{
  email: string;
  password: string;  // 1–256 chars
  captchaToken?: string;  // 1–2048 chars
}
```

**Response `200`**

```ts
{
  challengeId: string;
  expiresIn: number;
  resendIn: number;
}
```

---

<a id="post-auth-admin-login-verify"></a>
##### `POST /auth/admin/login/verify`

**Step 2: verify the OTP; sets the admin refresh cookie**

🌐 **Public** — no login needed.

**Request body**

```ts
{
  challengeId: string;  // min 1 chars
  code: string;  // pattern `^\d{6}$`
}
```

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

<a id="post-auth-admin-refresh"></a>
##### `POST /auth/admin/refresh`

**New access token from the admin refresh cookie**

🌐 **Public** — no login needed.

Fails after ADMIN_IDLE_TIMEOUT (1 hour) without a refresh: idle logout.

**Request body:** none.

**Response `200`**

```ts
{
  accessToken: string;
  expiresIn: number;
  user: {
    id: string;
    role: "user" | "owner" | "staff" | "super_admin" | "admin" | "manager" | "support";
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  isNewUser: boolean;
}
```

---

<a id="post-auth-admin-logout"></a>
##### `POST /auth/admin/logout`

🌐 **Public** — no login needed.

**Request body:** none.

**Response `204`** — no content.

---

<a id="post-auth-admin-setup-password"></a>
##### `POST /auth/admin/setup-password`

**Set the admin password from an invite or reset link**

🌐 **Public** — no login needed.

Send the token from the link (#token=…). Works once. Then log in with email + password + OTP.

**Request body**

```ts
{
  token: string;  // 20–200 chars
  password: string;  // 12–256 chars
}
```

**Response `204`** — no content.

---

### Public browsing (no login)

#### Tag: browse

<a id="get-browse-feed"></a>
##### `GET /browse/feed`

**Offers and coupons near a location (U-05, U-07, U-34)**

🌐 **Public, login optional** — send the access token when logged in to get personal fields (an *expired* token still answers `TOKEN_EXPIRED`, so refresh first).

Live offers of live shops, 20 per page. sort=popular (default): highest score first — likes, nearness and freshness, ×1.5 for Premium shops (PRD §10 Feed ranking); sort=distance: nearest first (Premium shops lead within each 1 km band); sort=newest. type=coupons: only claimable coupons; type=offers: offers without one. Logged in: `liked` per card (null for guests).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `lat` | `number` | yes | -90–90 |
| `lng` | `number` | yes | -180–180 |
| `radiusKm` | `number` | no | default 5 |
| `category` | `string` | no | max 60 chars |
| `openNow` | `"true" \| "false"` | no |  |
| `q` | `string` | no | 2–60 chars |
| `sort` | `"popular" \| "distance" \| "newest"` | no | default "popular" |
| `page` | `number` | no | int; 1–50; default 1 |
| `type` | `"all" \| "offers" \| "coupons"` | no | default "all" |

**Response `200`**

```ts
{
  items: {
    offer: {
      id: string;
      title: string;
      poster: Media | null;
      images: Media[];
      likeCount: number;
      discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
      discountLabel: string;
      validTo: string;  // ISO date-time
      publishedAt: string | null;  // ISO date-time
    };
    coupon: {
      id: string;
      remaining: number;
      expiresAt: string;  // ISO date-time
    } | null;
    shop: {
      id: string;
      slug: string;
      name: string;
      logo: Media | null;
      category: {
        slug: string;
        name: string;
      } | null;
      addressLine: string | null;
      location: LatLng;
      distanceM: number;
      isOpenNow: boolean;
    };
    liked: boolean | null;
  }[];
  page: number;
  hasMore: boolean;
}
```

---

<a id="get-browse-events"></a>
##### `GET /browse/events`

**Local events near a location (U-30)**

🌐 **Public, login optional** — send the access token when logged in to get personal fields (an *expired* token still answers `TOKEN_EXPIRED`, so refresh first).

Live events that have not ended, 20 per page. sort=popular (default): likes, nearness and freshness (no Premium boost); sort=distance; sort=newest. Logged in: `liked` per card.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `lat` | `number` | yes | -90–90 |
| `lng` | `number` | yes | -180–180 |
| `radiusKm` | `number` | no | default 5 |
| `q` | `string` | no | 2–60 chars |
| `sort` | `"popular" \| "distance" \| "newest"` | no | default "popular" |
| `page` | `number` | no | int; 1–50; default 1 |

**Response `200`**

```ts
{
  items: {
    id: string;
    title: string;
    startsAt: string;  // ISO date-time
    endsAt: string;  // ISO date-time
    placeName: string;
    location: LatLng;
    distanceM: number;
    poster: Media | null;
    images: Media[];
    likeCount: number;
    liked: boolean | null;
    postedBy: {
      name: string;
      shop: {
        id: string;
        slug: string;
        name: string;
        logo: Media | null;
      } | null;
    };
  }[];
  page: number;
  hasMore: boolean;
}
```

---

<a id="get-browse-events-id"></a>
##### `GET /browse/events/{id}`

**A shared event (U-19, U-30)**

🌐 **Public, login optional** — send the access token when logged in to get personal fields (an *expired* token still answers `TOKEN_EXPIRED`, so refresh first).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  title: string;
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
  placeName: string;
  location: LatLng;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  liked: boolean | null;
  postedBy: {
    name: string;
    shop: {
      id: string;
      slug: string;
      name: string;
      logo: Media | null;
    } | null;
  };
  description: string;
}
```

**Documented errors**

- **404** — NOT_FOUND: the event ended or is not live

---

<a id="get-browse-shops"></a>
##### `GET /browse/shops`

**Live shops near a location, for the list and the map (U-06)**

🌐 **Public** — no login needed.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `lat` | `number` | yes | -90–90 |
| `lng` | `number` | yes | -180–180 |
| `radiusKm` | `number` | no | default 5 |
| `category` | `string` | no | max 60 chars |
| `openNow` | `"true" \| "false"` | no |  |
| `q` | `string` | no | 2–60 chars |
| `sort` | `"distance" \| "newest"` | no | default "distance" |
| `page` | `number` | no | int; 1–50; default 1 |

**Response `200`**

```ts
{
  items: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
    category: {
      slug: string;
      name: string;
    } | null;
    addressLine: string | null;
    location: LatLng;
    distanceM: number;
    isOpenNow: boolean;
    signboardPhoto: Media | null;
    liveOffers: number;
    liveCoupons: number;
    followerCount: number;
  }[];
  page: number;
  hasMore: boolean;
}
```

---

<a id="get-browse-banners"></a>
##### `GET /browse/banners`

**Area banners to show first (U-04)**

🌐 **Public** — no login needed.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `lat` | `number` | yes | -90–90 |
| `lng` | `number` | yes | -180–180 |
| `radiusKm` | `number` | no | default 5 |

**Response `200`**

```ts
{
  banners: {
    id: string;
    image: Media;
    shopSlug: string;
    offerId: string | null;
  }[];
}
```

---

<a id="get-browse-shops-slug"></a>
##### `GET /browse/shops/{slug}`

**Public shop page (U-08, U-09); shared links open it (U-19)**

🌐 **Public, login optional** — send the access token when logged in to get personal fields (an *expired* token still answers `TOKEN_EXPIRED`, so refresh first).

Logged in: also isFollowing and coupon.claimed. `{slug}` may also be the shop's id: the shop's QR code holds `/s/<shop id>` (`shopQrPath`, `isShopId` in `@adsapp/shared`), and the web app moves it on to `/s/<slug>`. `/browse/shops/{slug}/items` takes the id too.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `slug` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: {
    slug: string;
    name: string;
  } | null;
  place: PlaceRef | null;
  logo: Media | null;
  signboardPhoto: Media | null;
  bannerImage: Media | null;
  photos: Media[];
  location: LatLng | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  timings: ShopTimings | null;
  isOpenNow: boolean;
  whatsapp: string | null;
  landline: string | null;
  followerCount: number;
  isFollowing: boolean | null;
  delivery: {
    radiusM: number;
    fee: number;
    minOrderValue: number | null;
    freeDeliveryAbove: number | null;
    timeMinMinutes: number | null;
    timeMaxMinutes: number | null;
    hours: TimeRange | null;
    deliversNow: boolean;
  } | null;
  takesAppointments: boolean;
  offers: {
    id: string;
    title: string;
    poster: Media | null;
    images: Media[];
    likeCount: number;
    discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
    discountLabel: string;
    validTo: string;  // ISO date-time
    publishedAt: string | null;  // ISO date-time
    liked: boolean | null;
    terms: string | null;
    validFrom: string;  // ISO date-time
    items: {
      id: string;
      name: string;
    }[];
    coupon: {
      id: string;
      remaining: number;
      expiresAt: string;  // ISO date-time
      claimed: boolean | null;
    } | null;
  }[];
  items: {
    id: string;
    name: string;
    description: string | null;
    category: string | null;
    photo: Media | null;
    price: number;
    offerPrice: number | null;
    discountPercent: number | null;
    isOfferItem: boolean;
    inStock: boolean;
  }[];
  itemsHasMore: boolean;
  events: {
    id: string;
    title: string;
    startsAt: string;  // ISO date-time
    endsAt: string;  // ISO date-time
    placeName: string;
    poster: Media | null;
    likeCount: number;
  }[];
}
```

**Documented errors**

- **404** — NOT_FOUND: no live shop with this link

---

<a id="get-browse-shops-slug-items"></a>
##### `GET /browse/shops/{slug}/items`

**More of a shop's items, 50 a page (U-09, LIM-15)**

🌐 **Public** — no login needed.

The shop page carries page 1 (itemsHasMore says if there is more). Visible items, offer items first; empty when the shop does not take orders.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `slug` | `string` | yes |  |

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `page` | `number` | no | int; 1–100; default 1 |

**Response `200`**

```ts
{
  items: {
    id: string;
    name: string;
    description: string | null;
    category: string | null;
    photo: Media | null;
    price: number;
    offerPrice: number | null;
    discountPercent: number | null;
    isOfferItem: boolean;
    inStock: boolean;
  }[];
  page: number;
  hasMore: boolean;
}
```

**Documented errors**

- **404** — NOT_FOUND: no live shop with this link

---

<a id="get-browse-offers-id"></a>
##### `GET /browse/offers/{id}`

**A shared offer (U-19)**

🌐 **Public, login optional** — send the access token when logged in to get personal fields (an *expired* token still answers `TOKEN_EXPIRED`, so refresh first).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountLabel: string;
  validTo: string;  // ISO date-time
  publishedAt: string | null;  // ISO date-time
  liked: boolean | null;
  terms: string | null;
  validFrom: string;  // ISO date-time
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    remaining: number;
    expiresAt: string;  // ISO date-time
    claimed: boolean | null;
  } | null;
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
    addressLine: string | null;
    location: LatLng | null;
    isOpenNow: boolean;
  };
}
```

**Documented errors**

- **404** — NOT_FOUND: the offer ended or is not live

---

<a id="get-browse-shops-slug-appointments"></a>
##### `GET /browse/shops/{slug}/appointments`

**Sessions for a day with tokens left, the days that can be booked, "open till"**

🌐 **Public** — no login needed.

`open` = false with `reason` (package, off, no_sessions, shop_not_live) when the shop takes no bookings. A session is open, full, closed or over.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `slug` | `string` | yes |  |

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `date` | `string` | no | pattern `^\d{4}-\d{2}-\d{2}$` |

**Response `200`**

```ts
{
  shop: {
    id: string;
    name: string;
    slug: string;
  };
  open: boolean;
  reason: "package" | "off" | "no_sessions" | "shop_not_live" | null;
  openTill: string | null;
  days: {
    date: string;
    bookable: boolean;
  }[];
  date: string;
  sessions: {
    start: string;
    end: string;
    minutes: number;
    firstToken: number;
    lastToken: number;
    tokensLeft: number;
    state: "open" | "full" | "closed" | "over";
  }[];
}
```

---

<a id="get-browse-videos"></a>
##### `GET /browse/videos`

**Videos in the radius: popular (creator points), nearest or newest; 20 per page**

🌐 **Public** — no login needed.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `lat` | `number` | yes | -90–90 |
| `lng` | `number` | yes | -180–180 |
| `radiusKm` | `number` | no | default 5 |
| `sort` | `"popular" \| "distance" \| "newest"` | no |  |
| `page` | `number` | no | int; 1–50; default 1 |

**Response `200`**

```ts
{
  items: {
    id: string;
    youtubeId: string;
    title: string;
    thumbnailUrl: string | null;
    channelName: string;
    caption: string | null;
    placeName: string;
    location: LatLng;
    distanceM: number;
    postedAt: string;  // ISO date-time
    byShop: boolean;
    creator: {
      id: string;
      name: string;
      channelHandle: string;
    } | null;
    shop: CategoryRef | null;
    paidPartnership: boolean;
  }[];
  page: number;
  hasMore: boolean;
  sort: "popular" | "distance" | "newest";
}
```

---

<a id="get-browse-videos-id"></a>
##### `GET /browse/videos/{id}`

🌐 **Public** — no login needed.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
}
```

---

<a id="get-browse-shops-slug-videos"></a>
##### `GET /browse/shops/{slug}/videos`

**Videos tagged to a shop, newest first**

🌐 **Public** — no login needed.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `slug` | `string` | yes |  |

**Response `200`**

```ts
{
  items: {
    id: string;
    youtubeId: string;
    title: string;
    thumbnailUrl: string | null;
    channelName: string;
    caption: string | null;
    placeName: string;
    location: LatLng;
    distanceM: number;
    postedAt: string;  // ISO date-time
    byShop: boolean;
    creator: {
      id: string;
      name: string;
      channelHandle: string;
    } | null;
    shop: CategoryRef | null;
    paidPartnership: boolean;
  }[];
}
```

---

#### Tag: places

<a id="get-categories"></a>
##### `GET /categories`

**Active shop categories, in display order**

🌐 **Public** — no login needed.

**Response `200`**

```ts
{
  id: string;
  name: string;
  slug: string;
  icon: string | null;
}[]
```

---

<a id="get-browse-places"></a>
##### `GET /browse/places`

**Places to browse: pincodes with live shops, near a location or by name / pincode**

🌐 **Public** — no login needed.

With lat/lng: places with at least `placeMinShops` live shops within 30 km, nearest first. With q: places whose locality or district matches, or whose pincode starts with q, any size. Open one by sending its lat/lng and radiusKm to the feeds. Rebuilt every hour.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `lat` | `number` | no | -90–90 |
| `lng` | `number` | no | -180–180 |
| `q` | `string` | no | 2–60 chars |

**Response `200`**

```ts
{
  items: {
    pincode: string;
    name: string;
    district: string;
    state: string;
    lat: number;
    lng: number;
    radiusKm: number;
    shopCount: number;
    distanceKm: number | null;
  }[];
}
```

---

#### Tag: billing

<a id="get-plans"></a>
##### `GET /plans`

**Plan levels with their limits, and the packages on sale with prices**

🌐 **Public** — no login needed.

**Response `200`**

```ts
{
  plans: {
    code: "free" | "starter" | "basic" | "premium";
    name: string;
  }[];
  packages: {
    maxOffers: number;
    maxCoupons: number;
    maxBanners: number;
    maxStaff: number;
    maxShopVideos: number;
    priorityRanking: boolean;
    notifyFollowers: boolean;
    allInsights: boolean;
    code: string;
    name: string;
    planCode: "free" | "starter" | "basic" | "premium";
    includesAppointments: boolean;
    includesDelivery: boolean;
    priceMonthly: number;
    priceWithGst: number;
    buyable: boolean;
    whatsappCreditsMonthly: number;
  }[];
  gstPercent: number;
  paymentsEnabled: boolean;
}
```

---

### End-user features

#### Tag: analytics

<a id="post-track"></a>
##### `POST /track`

**Record a shop visit, offer view, coupon tap or item tap**

🌐 **Public, login optional** — send the access token when logged in to get personal fields (an *expired* token still answers `TOKEN_EXPIRED`, so refresh first).

Send after the page or card is shown (not from server rendering). Guests send a `deviceId` kept in local storage. Always 204: invalid or excess events are dropped.

**Request body**

```ts
{
  type: "visit" | "offer_view" | "coupon_click" | "item_click";
  shopId: string;  // uuid
  refId?: string | null;  // uuid
  deviceId?: string | null;  // pattern `^[A-Za-z0-9_-]{8,64}$`
}
```

**Response `204`** — no content.

---

#### Tag: likes

<a id="put-offers-id-like"></a>
##### `PUT /offers/{id}/like`

**Like an offer (no-op if already liked)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  liked: boolean;
  likeCount: number;
}
```

**Documented errors**

- **403** — FORBIDDEN: your own shop's offer
- **404** — NOT_FOUND: the offer is not live

---

<a id="delete-offers-id-like"></a>
##### `DELETE /offers/{id}/like`

**Take back a like (no-op if not liked)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  liked: boolean;
  likeCount: number;
}
```

---

<a id="put-events-id-like"></a>
##### `PUT /events/{id}/like`

**Like an event (no-op if already liked)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  liked: boolean;
  likeCount: number;
}
```

**Documented errors**

- **403** — FORBIDDEN: your own event
- **404** — NOT_FOUND: the event is not live or has ended

---

<a id="delete-events-id-like"></a>
##### `DELETE /events/{id}/like`

**Take back a like on an event (no-op if not liked)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  liked: boolean;
  likeCount: number;
}
```

---

#### Tag: coupons

<a id="post-coupons-couponid-claim"></a>
##### `POST /coupons/{couponId}/claim`

**Get a coupon: one per person, while it lasts**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `couponId` | `string` | yes |  |

**Request body:** none.

**Response `201`**

```ts
{
  claimId: string;
  code: string;
  qrToken: string;
  status: "active" | "redeemed" | "expired";
  claimedAt: string;  // ISO date-time
  expiresAt: string;  // ISO date-time
  redeemedAt: string | null;  // ISO date-time
  offer: {
    id: string;
    title: string;
    discountLabel: string;
    terms: string | null;
    poster: Media | null;
  };
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
    addressLine: string | null;
    location: LatLng | null;
    timings: ShopTimings | null;
    isOpenNow: boolean;
    whatsapp: string | null;
  };
}
```

**Documented errors**

- **409** — ALREADY_CLAIMED, COUPON_SOLD_OUT or COUPON_UNAVAILABLE

---

<a id="get-me-coupons"></a>
##### `GET /me/coupons`

**Coupon wallet: active (default), redeemed or expired**

🔒 **Login required** — roles: `user`, `owner`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"active" \| "redeemed" \| "expired"` | no | default "active" |

**Response `200`**

```ts
{
  coupons: {
    claimId: string;
    code: string;
    qrToken: string;
    status: "active" | "redeemed" | "expired";
    claimedAt: string;  // ISO date-time
    expiresAt: string;  // ISO date-time
    redeemedAt: string | null;  // ISO date-time
    offer: {
      id: string;
      title: string;
      discountLabel: string;
      terms: string | null;
      poster: Media | null;
    };
    shop: {
      id: string;
      slug: string;
      name: string;
      logo: Media | null;
      addressLine: string | null;
      location: LatLng | null;
      timings: ShopTimings | null;
      isOpenNow: boolean;
      whatsapp: string | null;
    };
  }[];
}
```

---

#### Tag: profile

<a id="get-me-profile"></a>
##### `GET /me/profile`

**Name, phone, email, notification setting**

🔒 **Login required** — roles: `user`, `owner`.

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  phone: string | null;
  phoneVerified: boolean;
  email: string | null;
  emailVerified: boolean;
  role: string;
  notifyOffers: boolean;
  hasGoogle: boolean;
  createdAt: string;  // ISO date-time
}
```

---

<a id="patch-me-profile"></a>
##### `PATCH /me/profile`

**Change the name or the offer notifications setting**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  name?: string;  // 1–80 chars
  notifyOffers?: boolean;
}
```

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  phone: string | null;
  phoneVerified: boolean;
  email: string | null;
  emailVerified: boolean;
  role: string;
  notifyOffers: boolean;
  hasGoogle: boolean;
  createdAt: string;  // ISO date-time
}
```

---

<a id="post-me-contact-otp"></a>
##### `POST /me/contact/otp`

**Add or change phone/email, step 1: send a code to the new one**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  channel: "whatsapp";
  phone: string;
}
| {
  channel: "email";
  email: string;
}
```

**Response `200`**

```ts
{
  expiresIn: number;
  resendIn: number;
}
```

**Documented errors**

- **409** — PHONE_IN_USE or EMAIL_IN_USE

---

<a id="post-me-contact-verify"></a>
##### `POST /me/contact/verify`

**Step 2: verify the code; the new phone/email replaces the old one**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  channel: "whatsapp";
  phone: string;
  code: string;  // pattern `^\d{6}$`
}
| {
  channel: "email";
  email: string;
  code: string;  // pattern `^\d{6}$`
}
```

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  phone: string | null;
  phoneVerified: boolean;
  email: string | null;
  emailVerified: boolean;
  role: string;
  notifyOffers: boolean;
  hasGoogle: boolean;
  createdAt: string;  // ISO date-time
}
```

---

<a id="get-me-locations"></a>
##### `GET /me/locations`

**Saved locations, default first**

🔒 **Login required** — roles: `user`, `owner`.

**Response `200`**

```ts
{
  locations: {
    id: string;
    label: string;
    lat: number;
    lng: number;
    line: string | null;
    landmark: string | null;
    area: string | null;
    pincode: string | null;
    isDefault: boolean;
  }[];
}
```

---

<a id="post-me-locations"></a>
##### `POST /me/locations`

**Save a location (max 10). The first one is the default**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  label: string;  // 1–30 chars
  lat: number;  // -90–90
  lng: number;  // -180–180
  line?: string | null;  // max 200 chars
  landmark?: string | null;  // max 100 chars
  area?: string | null;  // max 80 chars
  pincode?: string | null;  // pattern `^[1-9]\d{5}$`
  isDefault?: boolean;  // default false
}
```

**Response `201`**

```ts
{
  id: string;
  label: string;
  lat: number;
  lng: number;
  line: string | null;
  landmark: string | null;
  area: string | null;
  pincode: string | null;
  isDefault: boolean;
}
```

---

<a id="put-me-locations-id"></a>
##### `PUT /me/locations/{id}`

**Edit a saved location (isDefault: true makes it the default)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  label: string;  // 1–30 chars
  lat: number;  // -90–90
  lng: number;  // -180–180
  line?: string | null;  // max 200 chars
  landmark?: string | null;  // max 100 chars
  area?: string | null;  // max 80 chars
  pincode?: string | null;  // pattern `^[1-9]\d{5}$`
  isDefault?: boolean;  // default false
}
```

**Response `200`**

```ts
{
  id: string;
  label: string;
  lat: number;
  lng: number;
  line: string | null;
  landmark: string | null;
  area: string | null;
  pincode: string | null;
  isDefault: boolean;
}
```

---

<a id="delete-me-locations-id"></a>
##### `DELETE /me/locations/{id}`

**Delete a saved location**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `204`** — no content.

---

<a id="get-me-following"></a>
##### `GET /me/following`

**Followed shops (U-12)**

🔒 **Login required** — roles: `user`, `owner`.

**Response `200`**

```ts
{
  shops: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
    isLive: boolean;
    muted: boolean;
    followedAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-me-delete-otp"></a>
##### `POST /me/delete/otp`

**Delete account, step 1: a code to your own phone or email**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  channel: "whatsapp" | "email";
}
```

**Response `200`**

```ts
{
  expiresIn: number;
  resendIn: number;
}
```

**Documented errors**

- **409** — ACCOUNT_DELETE_BLOCKED (owns a shop)

---

<a id="post-me-delete"></a>
##### `POST /me/delete`

**Delete account, step 2: removes personal data and logs out everywhere (U-20)**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  channel: "whatsapp" | "email";
  code: string;  // pattern `^\d{6}$`
}
```

**Response `204`** — no content.

---

<a id="post-shops-shopid-follow"></a>
##### `POST /shops/{shopId}/follow`

**Follow (no-op if already following)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `shopId` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  following: boolean;
  muted: boolean;
  followerCount: number;
}
```

---

<a id="patch-shops-shopid-follow"></a>
##### `PATCH /shops/{shopId}/follow`

**Mute or unmute this shop's offer notifications**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `shopId` | `string` | yes |  |

**Request body**

```ts
{
  muted: boolean;
}
```

**Response `200`**

```ts
{
  following: boolean;
  muted: boolean;
  followerCount: number;
}
```

---

<a id="delete-shops-shopid-follow"></a>
##### `DELETE /shops/{shopId}/follow`

**Unfollow (no-op if not following)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `shopId` | `string` | yes |  |

**Response `200`**

```ts
{
  following: boolean;
  muted: boolean;
  followerCount: number;
}
```

---

#### Tag: notifications

<a id="get-notifications"></a>
##### `GET /notifications`

**Notifications, newest first, with the unread count**

🔒 **Login required** — roles: `user`, `owner`, `staff`, `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `unreadOnly` | `"true" \| "false"` | no | default "false" |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 30 |

**Response `200`**

```ts
{
  notifications: {
    id: string;
    type: "new_offer" | "new_coupon" | "order_update" | "new_order" | "shop_status" | "report_outcome" | "ticket_reply" | "event_update" | "new_appointment" | "appointment_update" | "video_update" | "creator_update" | "banner_update" | "coins_update" | "system";
    title: string;
    body: string;
    link: string | null;
    shopId: string | null;
    offerId: string | null;
    orderId: string | null;
    read: boolean;
    createdAt: string;  // ISO date-time
  }[];
  unreadCount: number;
  nextCursor: string | null;
}
```

---

<a id="get-notifications-unread-count"></a>
##### `GET /notifications/unread-count`

**Badge count for the bell**

🔒 **Login required** — roles: `user`, `owner`, `staff`, `super_admin`, `admin`, `manager`, `support`.

**Response `200`**

```ts
{
  unreadCount: number;
}
```

---

<a id="post-notifications-read"></a>
##### `POST /notifications/read`

**Mark some ({ ids }) or all ({ all: true }) as read**

🔒 **Login required** — roles: `user`, `owner`, `staff`, `super_admin`, `admin`, `manager`, `support`.

**Request body**

```ts
{
  ids?: string[];  // 1–100 items; each: uuid
  all?: boolean;
}
```

**Response `200`**

```ts
{
  unreadCount: number;
}
```

---

<a id="post-notifications-push-tokens"></a>
##### `POST /notifications/push-tokens`

**Save this browser's FCM token (after the user allows notifications)**

🔒 **Login required** — roles: `user`, `owner`, `staff`, `super_admin`, `admin`, `manager`, `support`.

**Request body**

```ts
{
  token: string;  // 20–4096 chars
  device?: string | null;  // max 60 chars
}
```

**Response `204`** — no content.

---

<a id="post-notifications-push-tokens-remove"></a>
##### `POST /notifications/push-tokens/remove`

**Forget a push token (logout, or push turned off)**

🔒 **Login required** — roles: `user`, `owner`, `staff`, `super_admin`, `admin`, `manager`, `support`.

**Request body**

```ts
{
  token: string;  // 20–4096 chars
}
```

**Response `204`** — no content.

---

#### Tag: orders

<a id="post-orders"></a>
##### `POST /orders`

**Place a home-delivery order (cash on delivery)**

🔒 **Login required** — roles: `user`, `owner`.

One shop per order. The server re-prices the cart; send `expectedTotal` to get PRICE_CHANGED instead of a different total.

**Request body**

```ts
{
  shopId: string;  // uuid
  addressId: string;  // uuid
  items: {
    itemId: string;  // uuid
    quantity: number;  // int; 1–20
  }[];  // 1–50 items
  note?: string | null;  // max 300 chars
  contactPhone?: string | null;
  expectedTotal?: number | null;  // int; ≥ 0
}
```

**Response `201`**

```ts
{
  id: string;
  number: number;
  status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
  statusReason: string | null;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: "cash_on_delivery";
  createdAt: string;  // ISO date-time
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
    whatsapp: string | null;
    landline: string | null;
  };
  items: {
    itemId: string | null;
    name: string;
    price: number;
    quantity: number;
    lineTotal: number;
  }[];
  note: string | null;
  address: {
    label: string;
    line: string | null;
    landmark: string | null;
    area: string | null;
    pincode: string | null;
    lat: number;
    lng: number;
  } | null;
  timeline: {
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    at: string;  // ISO date-time
    reason: string | null;
    by: "customer" | "shop" | "adsapp" | null;
  }[];
  canCancel: boolean;
}
```

**Documented errors**

- **409** — ORDERS_UNAVAILABLE, NOT_DELIVERING_NOW, ITEM_UNAVAILABLE or PRICE_CHANGED
- **422** — OUTSIDE_DELIVERY_AREA, BELOW_MIN_ORDER, ADDRESS_INCOMPLETE or PHONE_REQUIRED

---

<a id="get-me-orders"></a>
##### `GET /me/orders`

**My orders, newest first (active or past)**

🔒 **Login required** — roles: `user`, `owner`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"all" \| "active" \| "past"` | no | default "all" |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–50; default 20 |

**Response `200`**

```ts
{
  orders: {
    id: string;
    number: number;
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    statusReason: string | null;
    subtotal: number;
    deliveryFee: number;
    total: number;
    paymentMethod: "cash_on_delivery";
    createdAt: string;  // ISO date-time
    shop: {
      id: string;
      slug: string;
      name: string;
      logo: Media | null;
    };
    itemCount: number;
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-me-orders-id"></a>
##### `GET /me/orders/{id}`

**Order detail with the status timeline**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  number: number;
  status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
  statusReason: string | null;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: "cash_on_delivery";
  createdAt: string;  // ISO date-time
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
    whatsapp: string | null;
    landline: string | null;
  };
  items: {
    itemId: string | null;
    name: string;
    price: number;
    quantity: number;
    lineTotal: number;
  }[];
  note: string | null;
  address: {
    label: string;
    line: string | null;
    landmark: string | null;
    area: string | null;
    pincode: string | null;
    lat: number;
    lng: number;
  } | null;
  timeline: {
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    at: string;  // ISO date-time
    reason: string | null;
    by: "customer" | "shop" | "adsapp" | null;
  }[];
  canCancel: boolean;
}
```

---

<a id="post-me-orders-id-cancel"></a>
##### `POST /me/orders/{id}/cancel`

**Cancel, only before the shop accepts**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason?: string | null;  // max 200 chars
}
```

**Response `200`**

```ts
{
  id: string;
  number: number;
  status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
  statusReason: string | null;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: "cash_on_delivery";
  createdAt: string;  // ISO date-time
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
    whatsapp: string | null;
    landline: string | null;
  };
  items: {
    itemId: string | null;
    name: string;
    price: number;
    quantity: number;
    lineTotal: number;
  }[];
  note: string | null;
  address: {
    label: string;
    line: string | null;
    landmark: string | null;
    area: string | null;
    pincode: string | null;
    lat: number;
    lng: number;
  } | null;
  timeline: {
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    at: string;  // ISO date-time
    reason: string | null;
    by: "customer" | "shop" | "adsapp" | null;
  }[];
  canCancel: boolean;
}
```

**Documented errors**

- **409** — ORDER_STATE_INVALID (already accepted)

---

#### Tag: appointments

<a id="post-appointments"></a>
##### `POST /appointments`

**Book a token in a session**

🔒 **Login required** — roles: `user`, `owner`.

Gives the lowest free token; the answer has a time window (never the exact time). Status is confirmed, or pending when the shop approves each booking.

**Request body**

```ts
{
  shopId: string;  // uuid
  date: string;  // pattern `^\d{4}-\d{2}-\d{2}$`
  sessionStart: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
  name: string;  // 2–60 chars
  phone: string;
}
```

**Response `201`**

```ts
{
  id: string;
  token: string;
  tokenNumber: number;
  isExtra: boolean;
  shop: {
    id: string;
    name: string;
    slug: string;
    whatsapp: string | null;
  };
  date: string;
  session: {
    start: string;
    end: string;
  };
  window: {
    from: string;  // ISO date-time
    to: string;  // ISO date-time
  };
  status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
  cancelledBy: "customer" | "shop" | "system" | null;
  reason: string | null;
  name: string;
  phone: string | null;
  canCancel: boolean;
  createdAt: string;  // ISO date-time
}
```

**Documented errors**

- **403** — OWN_SHOP_APPOINTMENT
- **409** — APPOINTMENTS_UNAVAILABLE, SESSION_FULL, SESSION_UNAVAILABLE { reason } or APPOINTMENT_LIMIT { limit, scope: day | shop }

---

<a id="get-me-appointments"></a>
##### `GET /me/appointments`

**My bookings: upcoming (soonest first) or past (newest first)**

🔒 **Login required** — roles: `user`, `owner`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `when` | `"upcoming" \| "past"` | no | default "upcoming" |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–50; default 20 |

**Response `200`**

```ts
{
  appointments: {
    id: string;
    token: string;
    tokenNumber: number;
    isExtra: boolean;
    shop: {
      id: string;
      name: string;
      slug: string;
      whatsapp: string | null;
    };
    date: string;
    session: {
      start: string;
      end: string;
    };
    window: {
      from: string;  // ISO date-time
      to: string;  // ISO date-time
    };
    status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
    cancelledBy: "customer" | "shop" | "system" | null;
    reason: string | null;
    name: string;
    phone: string | null;
    canCancel: boolean;
    createdAt: string;  // ISO date-time
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-me-appointments-id"></a>
##### `GET /me/appointments/{id}`

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  token: string;
  tokenNumber: number;
  isExtra: boolean;
  shop: {
    id: string;
    name: string;
    slug: string;
    whatsapp: string | null;
  };
  date: string;
  session: {
    start: string;
    end: string;
  };
  window: {
    from: string;  // ISO date-time
    to: string;  // ISO date-time
  };
  status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
  cancelledBy: "customer" | "shop" | "system" | null;
  reason: string | null;
  name: string;
  phone: string | null;
  canCancel: boolean;
  createdAt: string;  // ISO date-time
}
```

---

<a id="post-me-appointments-id-cancel"></a>
##### `POST /me/appointments/{id}/cancel`

**Cancel, until the token’s time**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason?: string;  // 3–200 chars
}
```

**Response `200`**

```ts
{
  id: string;
  token: string;
  tokenNumber: number;
  isExtra: boolean;
  shop: {
    id: string;
    name: string;
    slug: string;
    whatsapp: string | null;
  };
  date: string;
  session: {
    start: string;
    end: string;
  };
  window: {
    from: string;  // ISO date-time
    to: string;  // ISO date-time
  };
  status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
  cancelledBy: "customer" | "shop" | "system" | null;
  reason: string | null;
  name: string;
  phone: string | null;
  canCancel: boolean;
  createdAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — APPOINTMENT_STATE_INVALID

---

#### Tag: events

<a id="post-events-uploads"></a>
##### `POST /events/uploads`

**Pre-signed URL for one event photo**

🔒 **Login required** — roles: `user`, `owner`.

PUT the file there, then send the key to POST /events/uploads/confirm.

**Request body**

```ts
{
  contentType: "image/jpeg" | "image/png" | "image/webp";
  size: number;  // int; 0–10485760
}
```

**Response `201`**

```ts
{
  key: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}
```

---

<a id="post-events-uploads-confirm"></a>
##### `POST /events/uploads/confirm`

**Check and prepare an uploaded event photo**

🔒 **Login required** — roles: `user`, `owner`.

After the PUT. Send the returned key in `images` (1 to 3, cover first).

**Request body**

```ts
{
  key: string;  // 1–300 chars
}
```

**Response `200`**

```ts
{
  key: string;
  url: string;
  sizes: {
    sm: string;
    md: string;
    lg: string;
  };
}
```

**Documented errors**

- **422** — MEDIA_INVALID { field, reason }
- **503** — MEDIA_NOT_READY: try again

---

<a id="post-events"></a>
##### `POST /events`

**Start an event (saved as a draft until paid)**

🔒 **Login required** — roles: `user`, `owner`.

The place can be anywhere in India (OUTSIDE_SERVICE_AREA otherwise); the event must end within the admin limit (default 30 days). Only you see a draft.

**Request body**

```ts
{
  title: string;  // 3–80 chars
  description: string;  // 1–1000 chars
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
  location: LatLng;
  placeName: string;  // 2–120 chars
  images: string[];  // max 3 items; each: 1–300 chars
  tagMyShop?: boolean;  // default false
}
```

**Response `201`**

```ts
{
  id: string;
  title: string;
  description: string;
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
  location: LatLng | null;
  placeName: string;
  poster: Media | null;
  images: Media[];
  state: "draft" | "live" | "paused" | "ended" | "removed";
  statusReason: string | null;
  likeCount: number;
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
  } | null;
  paid: boolean;
  payment: {
    id: string;
    amount: number;
    status: "created" | "paid" | "failed" | "refunded" | "partially_refunded";
    invoiceNumber: string | null;
    paidAt: string | null;  // ISO date-time
  } | null;
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **422** — EVENT_IMAGE_REQUIRED, EVENT_DATES_INVALID, OUTSIDE_SERVICE_AREA or MEDIA_INVALID

---

<a id="get-events-mine"></a>
##### `GET /events/mine`

**My events (U-32), newest first**

🔒 **Login required** — roles: `user`, `owner`.

**Response `200`**

```ts
{
  events: {
    id: string;
    title: string;
    description: string;
    startsAt: string;  // ISO date-time
    endsAt: string;  // ISO date-time
    location: LatLng | null;
    placeName: string;
    poster: Media | null;
    images: Media[];
    state: "draft" | "live" | "paused" | "ended" | "removed";
    statusReason: string | null;
    likeCount: number;
    shop: {
      id: string;
      slug: string;
      name: string;
      logo: Media | null;
    } | null;
    paid: boolean;
    payment: {
      id: string;
      amount: number;
      status: "created" | "paid" | "failed" | "refunded" | "partially_refunded";
      invoiceNumber: string | null;
      paidAt: string | null;  // ISO date-time
    } | null;
    wentLiveAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
    updatedAt: string;  // ISO date-time
  }[];
}
```

---

<a id="get-events-mine-id"></a>
##### `GET /events/mine/{id}`

**One of my events**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  title: string;
  description: string;
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
  location: LatLng | null;
  placeName: string;
  poster: Media | null;
  images: Media[];
  state: "draft" | "live" | "paused" | "ended" | "removed";
  statusReason: string | null;
  likeCount: number;
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
  } | null;
  paid: boolean;
  payment: {
    id: string;
    amount: number;
    status: "created" | "paid" | "failed" | "refunded" | "partially_refunded";
    invoiceNumber: string | null;
    paidAt: string | null;  // ISO date-time
  } | null;
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

<a id="put-events-id"></a>
##### `PUT /events/{id}`

**Edit an event**

🔒 **Login required** — roles: `user`, `owner`.

A draft can change anything. Once paid, only the title, description and photos can change.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  title: string;  // 3–80 chars
  description: string;  // 1–1000 chars
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
  location: LatLng;
  placeName: string;  // 2–120 chars
  images: string[];  // max 3 items; each: 1–300 chars
  tagMyShop?: boolean;  // default false
}
```

**Response `200`**

```ts
{
  id: string;
  title: string;
  description: string;
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
  location: LatLng | null;
  placeName: string;
  poster: Media | null;
  images: Media[];
  state: "draft" | "live" | "paused" | "ended" | "removed";
  statusReason: string | null;
  likeCount: number;
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
  } | null;
  paid: boolean;
  payment: {
    id: string;
    amount: number;
    status: "created" | "paid" | "failed" | "refunded" | "partially_refunded";
    invoiceNumber: string | null;
    paidAt: string | null;  // ISO date-time
  } | null;
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — EVENT_LOCKED { fields } or EVENT_STATE_INVALID

---

<a id="delete-events-id"></a>
##### `DELETE /events/{id}`

**Delete an event (no refund)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `204`** — no content.

---

<a id="get-events-pricing"></a>
##### `GET /events/pricing`

**Event post price (incl. GST) and the longest an event can run**

🌐 **Public** — no login needed.

**Response `200`**

```ts
{
  available: boolean;
  price: number;
  priceWithGst: number;
  maxDays: number;
}
```

---

<a id="post-events-id-checkout"></a>
##### `POST /events/{id}/checkout`

**Start paying for a draft event**

🔒 **Login required** — roles: `user`, `owner`.

Open Razorpay Checkout with `order_id = razorpayOrderId`, then send the result to POST /events/:id/checkout/verify.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  paymentId: string;
  razorpayOrderId: string;
  keyId: string;
  amount: number;
  currency: "INR";
  description: string;
}
```

**Documented errors**

- **409** — EVENT_STATE_INVALID: already paid
- **503** — PAYMENTS_UNAVAILABLE: no price set yet, or online payment off

---

<a id="post-events-id-checkout-verify"></a>
##### `POST /events/{id}/checkout/verify`

**Confirm the payment: the event goes live**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  razorpayOrderId: string;  // 1–64 chars
  razorpayPaymentId: string;  // 1–64 chars
  razorpaySignature: string;  // 1–256 chars
}
```

**Response `200`**

```ts
{
  id: string;
  title: string;
  description: string;
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
  location: LatLng | null;
  placeName: string;
  poster: Media | null;
  images: Media[];
  state: "draft" | "live" | "paused" | "ended" | "removed";
  statusReason: string | null;
  likeCount: number;
  shop: {
    id: string;
    slug: string;
    name: string;
    logo: Media | null;
  } | null;
  paid: boolean;
  payment: {
    id: string;
    amount: number;
    status: "created" | "paid" | "failed" | "refunded" | "partially_refunded";
    invoiceNumber: string | null;
    paidAt: string | null;  // ISO date-time
  } | null;
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **400** — PAYMENT_INVALID: bad signature

---

<a id="get-events-payments-paymentid-invoice"></a>
##### `GET /events/payments/{paymentId}/invoice`

**The GST invoice of an event payment, as a printable page**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `paymentId` | `string` | yes |  |

**Response `200`** — see description.

---

#### Tag: videos

<a id="post-videos-preview"></a>
##### `POST /videos/preview`

**Check a YouTube Shorts link: title, thumbnail, channel**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  url: string;  // 10–300 chars
}
```

**Response `200`**

```ts
{
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  channelHandle: string | null;
}
```

**Documented errors**

- **422** — VIDEO_LINK_INVALID or VIDEO_UNAVAILABLE

---

<a id="post-videos"></a>
##### `POST /videos`

**Post a video (a reel, once the creator programme is on)**

🔒 **Login required** — roles: `user`, `owner`.

Live at once. With the programme on only approved creators post, from their own channel. A video tagged to the owner’s own shop becomes a shop video (plan limit, shop pin).

**Request body**

```ts
{
  url: string;  // 10–300 chars
  location: LatLng;
  placeName: string;  // 2–80 chars
  shopId?: string | null;  // uuid
  caption?: string | null;  // max 200 chars
  paidPartnership?: boolean;  // default false
}
```

**Response `201`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
  status: "live" | "hidden" | "removed" | "unavailable";
  statusReason: string | null;
  hiddenByOwner: boolean;
}
```

**Documented errors**

- **403** — CREATOR_REQUIRED, VIDEO_POSTING_BLOCKED or PLAN_LIMIT_REACHED
- **409** — VIDEO_ALREADY_POSTED
- **422** — VIDEO_LINK_INVALID, VIDEO_UNAVAILABLE, VIDEO_NOT_FROM_CHANNEL or OUTSIDE_SERVICE_AREA

---

<a id="get-videos-mine"></a>
##### `GET /videos/mine`

**My videos with their status, and whether I may post now**

🔒 **Login required** — roles: `user`, `owner`.

**Response `200`**

```ts
{
  items: {
    id: string;
    youtubeId: string;
    title: string;
    thumbnailUrl: string | null;
    channelName: string;
    caption: string | null;
    placeName: string;
    location: LatLng;
    distanceM: number;
    postedAt: string;  // ISO date-time
    byShop: boolean;
    creator: {
      id: string;
      name: string;
      channelHandle: string;
    } | null;
    shop: CategoryRef | null;
    paidPartnership: boolean;
    status: "live" | "hidden" | "removed" | "unavailable";
    statusReason: string | null;
    hiddenByOwner: boolean;
  }[];
  canPost: boolean;
  reason: "creator_required" | "blocked" | null;
}
```

---

<a id="put-videos-id"></a>
##### `PUT /videos/{id}`

**Edit caption, place, shop tag or Paid partnership (not the link)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  location: LatLng;
  placeName: string;  // 2–80 chars
  shopId?: string | null;  // uuid
  caption?: string | null;  // max 200 chars
  paidPartnership?: boolean;  // default false
}
```

**Response `200`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
  status: "live" | "hidden" | "removed" | "unavailable";
  statusReason: string | null;
  hiddenByOwner: boolean;
}
```

---

<a id="delete-videos-id"></a>
##### `DELETE /videos/{id}`

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `204`** — no content.

---

#### Tag: reports

<a id="post-reports"></a>
##### `POST /reports`

**Report a shop, offer, coupon or item**

🔒 **Login required** — roles: `user`, `owner`.

One report per user per shop every 30 days. Reports from 3 different users pause the shop until a manager checks it.

**Request body**

```ts
{
  targetType: "shop" | "offer" | "coupon" | "item" | "event" | "video" | "reel_request";
  targetId: string;  // uuid
  reason: "fake_shop" | "wrong_location" | "offer_not_honoured" | "banned_items" | "offensive" | "duplicate" | "spam" | "misleading" | "wrong_place_or_date" | "not_my_video" | "copyright" | "unsafe_work" | "other";
  note?: string | null;  // max 500 chars
  photo?: string | null;  // 1–300 chars
}
```

**Response `201`**

```ts
{
  id: string;
  message: string;
}
```

**Documented errors**

- **403** — REPORTING_DISABLED
- **409** — ALREADY_REPORTED { retryAfter }

---

<a id="post-reports-uploads"></a>
##### `POST /reports/uploads`

**Pre-signed upload for the optional photo**

🔒 **Login required** — roles: `user`, `owner`.

PUT the file there, then send the key to POST /reports/uploads/confirm.

**Request body**

```ts
{
  contentType: "image/jpeg" | "image/png" | "image/webp";
  size: number;  // int; 0–10485760
}
```

**Response `201`**

```ts
{
  key: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}
```

---

<a id="post-reports-uploads-confirm"></a>
##### `POST /reports/uploads/confirm`

**Check and prepare the uploaded photo; send the returned key as `photo`**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  key: string;  // 1–300 chars
}
```

**Response `200`**

```ts
{
  key: string;
  url: string;
  sizes: {
    sm: string;
    md: string;
    lg: string;
  };
}
```

**Documented errors**

- **422** — MEDIA_INVALID { field, reason }
- **503** — MEDIA_NOT_READY: try again

---

#### Tag: support

<a id="get-tickets"></a>
##### `GET /tickets`

**My tickets, most recently updated first**

🔒 **Login required** — roles: `user`, `owner`.

**Response `200`**

```ts
{
  tickets: {
    id: string;
    number: number;
    subject: string;
    status: "open" | "in_progress" | "resolved";
    shop: {
      id: string;
      name: string;
    } | null;
    createdAt: string;  // ISO date-time
    updatedAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-tickets"></a>
##### `POST /tickets`

**Raise a ticket (an owner’s is linked to their shop)**

🔒 **Login required** — roles: `user`, `owner`.

**Request body**

```ts
{
  subject: string;  // 3–120 chars
  body: string;  // 1–2000 chars
}
```

**Response `201`**

```ts
{
  id: string;
  number: number;
  subject: string;
  status: "open" | "in_progress" | "resolved";
  shop: {
    id: string;
    name: string;
  } | null;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
  messages: {
    id: string;
    body: string;
    from: "customer" | "adsapp";
    authorName: string | null;
    internal: boolean;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="get-tickets-id"></a>
##### `GET /tickets/{id}`

**A ticket with its messages**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  number: number;
  subject: string;
  status: "open" | "in_progress" | "resolved";
  shop: {
    id: string;
    name: string;
  } | null;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
  messages: {
    id: string;
    body: string;
    from: "customer" | "adsapp";
    authorName: string | null;
    internal: boolean;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-tickets-id-messages"></a>
##### `POST /tickets/{id}/messages`

**Add a message (re-opens a resolved ticket)**

🔒 **Login required** — roles: `user`, `owner`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  body: string;  // 1–2000 chars
}
```

**Response `201`**

```ts
{
  id: string;
  number: number;
  subject: string;
  status: "open" | "in_progress" | "resolved";
  shop: {
    id: string;
    name: string;
  } | null;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
  messages: {
    id: string;
    body: string;
    from: "customer" | "adsapp";
    authorName: string | null;
    internal: boolean;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

#### Tag: coins

<a id="get-me-creator-code"></a>
##### `GET /me/creator-code`

**Can I still enter a code (until when), and a bonus waiting for a phone**

🔒 **Login required** — roles: `user`.

**Response `200`**

```ts
{
  canEnterCreatorCode: boolean;
  enterBy: string | null;  // ISO date-time
  creatorBonusPending: {
    creatorName: string;
    coins: number;
  } | null;
}
```

---

<a id="post-me-creator-code"></a>
##### `POST /me/creator-code`

**Use a creator code (new accounts only); coins now, or once a phone is verified**

🔒 **Login required** — roles: `user`.

**Request body**

```ts
{
  code: string;  // 4–24 chars
}
```

**Response `200`**

```ts
{
  status: "credited" | "waiting_for_phone";
  coins: number;
  creatorName: string;
}
```

**Documented errors**

- **409** — CODE_ALREADY_USED or CODE_WINDOW_CLOSED

---

<a id="get-me-coins"></a>
##### `GET /me/coins`

**Coins balance, its value, history and a waiting bonus**

🔒 **Login required** — roles: `user`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 30 |

**Response `200`**

```ts
{
  balance: number;
  valuePaise: number;
  coinValuePaise: number;
  creatorBonusPending: {
    creatorName: string;
    coins: number;
  } | null;
  history: {
    id: string;
    amount: number;
    reason: "signup_bonus" | "voided" | "admin_adjustment";
    description: string;
    balanceAfter: number;
    createdAt: string;  // ISO date-time
  }[];
  nextCursor: string | null;
}
```

---

#### Tag: creators

<a id="get-c-code"></a>
##### `GET /c/{code}`

**Is this creator code valid; the creator’s name and the coins it gives**

🌐 **Public** — no login needed.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `code` | `string` | yes |  |

**Response `200`**

```ts
{
  valid: boolean;
  code: string | null;
  creatorName: string | null;
  coins: number;
}
```

---

<a id="get-me-creator"></a>
##### `GET /me/creator`

**Where I stand: none, pending, approved, rejected, revoked, blocked**

🔒 **Login required** — roles: `user`.

**Response `200`**

```ts
{
  enabled: boolean;
  state: "none" | "pending" | "approved" | "rejected" | "revoked" | "blocked";
  minSubscribers: number;
  application: {
    id: string;
    channelHandle: string;
    channelUrl: string;
    subscribers: number;
    home: PlaceRef | null;
    categories: {
      id: string;
      name: string;
    }[];
    bio: string;
    status: "pending" | "approved" | "rejected" | "withdrawn";
    rejectReason: string | null;
    createdAt: string;  // ISO date-time
    reviewedAt: string | null;  // ISO date-time
  } | null;
  reapplyAt: string | null;  // ISO date-time
}
```

---

<a id="post-me-creator-uploads"></a>
##### `POST /me/creator/uploads`

**A private upload URL for one YouTube Studio screenshot**

🔒 **Login required** — roles: `user`.

**Request body**

```ts
{
  contentType: "image/jpeg" | "image/png" | "image/webp";
  size: number;  // int; 0–10485760
}
```

**Response `200`**

```ts
{
  key: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}
```

---

<a id="post-me-creator-application"></a>
##### `POST /me/creator/application`

**Apply: channel, subscribers, 1–3 screenshots, home pincode, categories, bio**

🔒 **Login required** — roles: `user`.

**Request body**

```ts
{
  channelUrl: string;  // max 200 chars
  subscribers: number;  // int; 0–1000000000
  screenshots: string[];  // 1–3 items; each: 1–300 chars
  homePincode: string;  // pattern `^[1-9]\d{5}$`
  categoryIds: string[];  // 1–3 items; each: uuid
  bio: string;  // 10–300 chars
  consent: true;
}
```

**Response `200`**

```ts
{
  enabled: boolean;
  state: "none" | "pending" | "approved" | "rejected" | "revoked" | "blocked";
  minSubscribers: number;
  application: {
    id: string;
    channelHandle: string;
    channelUrl: string;
    subscribers: number;
    home: PlaceRef | null;
    categories: {
      id: string;
      name: string;
    }[];
    bio: string;
    status: "pending" | "approved" | "rejected" | "withdrawn";
    rejectReason: string | null;
    createdAt: string;  // ISO date-time
    reviewedAt: string | null;  // ISO date-time
  } | null;
  reapplyAt: string | null;  // ISO date-time
}
```

**Documented errors**

- **403** — CREATOR_BLOCKED, or not a customer account
- **409** — CREATOR_APPLICATION_EXISTS, CREATOR_REAPPLY_WAIT { reapplyAt } or CHANNEL_ALREADY_CREATOR

---

<a id="delete-me-creator-application"></a>
##### `DELETE /me/creator/application`

**Withdraw the waiting application**

🔒 **Login required** — roles: `user`.

**Response `200`**

```ts
{
  enabled: boolean;
  state: "none" | "pending" | "approved" | "rejected" | "revoked" | "blocked";
  minSubscribers: number;
  application: {
    id: string;
    channelHandle: string;
    channelUrl: string;
    subscribers: number;
    home: PlaceRef | null;
    categories: {
      id: string;
      name: string;
    }[];
    bio: string;
    status: "pending" | "approved" | "rejected" | "withdrawn";
    rejectReason: string | null;
    createdAt: string;  // ISO date-time
    reviewedAt: string | null;  // ISO date-time
  } | null;
  reapplyAt: string | null;  // ISO date-time
}
```

---

<a id="get-creator-dashboard"></a>
##### `GET /creator/dashboard`

**Code and link, points, rank in my district, code sign-ups, daily chart, live reels**

🔒 **Login required** — roles: `user`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `days` | `number` | no | default 30 |

**Response `200`**

```ts
{
  profile: {
    id: string;
    name: string;
    channelHandle: string;
    channelUrl: string;
    bio: string;
    home: PlaceRef | null;
    categories: {
      id: string;
      name: string;
    }[];
    approvedAt: string;  // ISO date-time
  };
  code: {
    code: string;
    link: string;
    active: boolean;
  } | null;
  points: number;
  rank: {
    position: number;
    of: number;
    district: string;
  } | null;
  signups: {
    today: number;
    last30Days: number;
    total: number;
    waiting: number;
  };
  series: {
    date: string;
    count: number;
  }[];
  liveReels: number;
}
```

---

<a id="put-creator-profile"></a>
##### `PUT /creator/profile`

**Bio, home pincode and categories (the channel changes through support)**

🔒 **Login required** — roles: `user`.

**Request body**

```ts
{
  homePincode: string;  // pattern `^[1-9]\d{5}$`
  categoryIds: string[];  // 1–3 items; each: uuid
  bio: string;  // 10–300 chars
}
```

**Response `200`**

```ts
{
  profile: {
    id: string;
    name: string;
    channelHandle: string;
    channelUrl: string;
    bio: string;
    home: PlaceRef | null;
    categories: {
      id: string;
      name: string;
    }[];
    approvedAt: string;  // ISO date-time
  };
  code: {
    code: string;
    link: string;
    active: boolean;
  } | null;
  points: number;
  rank: {
    position: number;
    of: number;
    district: string;
  } | null;
  signups: {
    today: number;
    last30Days: number;
    total: number;
    waiting: number;
  };
  series: {
    date: string;
    count: number;
  }[];
  liveReels: number;
}
```

---

<a id="get-creators-id"></a>
##### `GET /creators/{id}`

🌐 **Public** — no login needed.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  name: string;
  channelHandle: string;
  channelUrl: string;
  bio: string;
  home: PlaceRef | null;
  categories: {
    id: string;
    name: string;
  }[];
}
```

---

<a id="get-creators-id-videos"></a>
##### `GET /creators/{id}/videos`

**The creator’s live reels, newest first**

🌐 **Public** — no login needed.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  items: {
    id: string;
    youtubeId: string;
    title: string;
    thumbnailUrl: string | null;
    channelName: string;
    caption: string | null;
    placeName: string;
    location: LatLng;
    distanceM: number;
    postedAt: string;  // ISO date-time
    byShop: boolean;
    creator: {
      id: string;
      name: string;
      channelHandle: string;
    } | null;
    shop: CategoryRef | null;
    paidPartnership: boolean;
  }[];
}
```

---

<a id="get-creator-reel-requests"></a>
##### `GET /creator/reel-requests`

**Open requests of live shops in the radius, nearest first**

🔒 **Login required** — roles: `user`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `lat` | `number` | yes | -90–90 |
| `lng` | `number` | yes | -180–180 |
| `radiusKm` | `number` | no | default 5 |
| `categoryId` | `string` | no | uuid |
| `page` | `number` | no | int; 1–50; default 1 |

**Response `200`**

```ts
{
  items: {
    id: string;
    title: string;
    details: string;
    creatorOffer: string | null;
    images: Media[];
    categories: {
      id: string;
      name: string;
    }[];
    endsAt: string;  // ISO date-time
    distanceM: number;
    shop: {
      id: string;
      slug: string;
      name: string;
      logo: Media | null;
      category: string | null;
      whatsapp: string | null;
      phone: string | null;
    };
  }[];
  page: number;
  hasMore: boolean;
}
```

---

<a id="post-creator-reel-requests-id-view"></a>
##### `POST /creator/reel-requests/{id}/view`

**Opened a request (counted once a day)**

🔒 **Login required** — roles: `user`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `204`** — no content.

---

<a id="post-creator-reel-requests-id-contact"></a>
##### `POST /creator/reel-requests/{id}/contact`

**Tapped Call or WhatsApp (counted once a day)**

🔒 **Login required** — roles: `user`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  via: "call" | "whatsapp";
}
```

**Response `204`** — no content.

---

### Shop dashboard (owner and staff)

#### Tag: shop dashboard

<a id="get-shop"></a>
##### `GET /shop`

**The shop, with its status card (dashboard, wizard preview)**

🏪 **Shop dashboard** — permission `shop.view` (VIEW_SHOP): owner or staff.

**Response `200`**

```ts
{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
  } | null;
  place: PlaceRef | null;
  logo: Media | null;
  signboardPhoto: Media | null;
  bannerImage: Media | null;
  photos: Media[];
  location: LatLng | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  timings: ShopTimings | null;
  whatsapp: string | null;
  landline: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  deliveryAddonActive: boolean;
  deliveryLive: boolean;
  itemsEnabled: boolean;
  followerCount: number;
  statusCard: {
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    wizardStep: number;
    missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
  };
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

<a id="post-shop"></a>
##### `POST /shop`

**Wizard step 1 (Basics): create the shop**

🔒 **Login required** — roles: `owner`.

One shop per owner. Status starts as setting_up. WhatsApp defaults to the verified phone. Upload the logo afterwards and save it with PUT /shop/basics. Optional `referralCode` (letters, numbers, `-`, at most 30; saved in upper case, `""` = none; `createShopSchema` in `@adsapp/shared`): kept on the shop, never changed later, shown to admins on the shop and found by the admin shop search. `PUT /shop/basics` ignores it.

**Request body**

```ts
{
  name: string;  // 2–80 chars
  categoryId: string;  // uuid
  description?: string | null;  // max 500 chars
  logo?: string | null;  // 1–300 chars
}
```

**Response `201`**

```ts
{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
  } | null;
  place: PlaceRef | null;
  logo: Media | null;
  signboardPhoto: Media | null;
  bannerImage: Media | null;
  photos: Media[];
  location: LatLng | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  timings: ShopTimings | null;
  whatsapp: string | null;
  landline: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  deliveryAddonActive: boolean;
  deliveryLive: boolean;
  itemsEnabled: boolean;
  followerCount: number;
  statusCard: {
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    wizardStep: number;
    missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
  };
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — SHOP_ALREADY_EXISTS

---

<a id="get-shop-status"></a>
##### `GET /shop/status`

**The status card (S-03)**

🏪 **Shop dashboard** — permission `shop.view` (VIEW_SHOP): owner or staff.

setting_up (with the fields still missing), going_live (with goLiveAt for the countdown), live, paused or suspended (with the reason).

**Response `200`**

```ts
{
  status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
  statusReason: string | null;
  wizardStep: number;
  missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
  publishedAt: string | null;  // ISO date-time
  goLiveAt: string | null;  // ISO date-time
  wentLiveAt: string | null;  // ISO date-time
}
```

---

<a id="put-shop-basics"></a>
##### `PUT /shop/basics`

**Wizard step 1 (Basics): name, category, description, logo**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  name: string;  // 2–80 chars
  categoryId: string;  // uuid
  description?: string | null;  // max 500 chars
  logo?: string | null;  // 1–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
  } | null;
  place: PlaceRef | null;
  logo: Media | null;
  signboardPhoto: Media | null;
  bannerImage: Media | null;
  photos: Media[];
  location: LatLng | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  timings: ShopTimings | null;
  whatsapp: string | null;
  landline: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  deliveryAddonActive: boolean;
  deliveryLive: boolean;
  itemsEnabled: boolean;
  followerCount: number;
  statusCard: {
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    wizardStep: number;
    missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
  };
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

<a id="put-shop-location"></a>
##### `PUT /shop/location`

**Wizard step 2 (Location): map pin and address**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

The pin can be anywhere in India; the pincode is required and must be a real one (VALIDATION_FAILED on pincode otherwise). It makes the shop part of that place.

**Request body**

```ts
{
  lat: number;  // -90–90
  lng: number;  // -180–180
  addressLine: string;  // 5–200 chars
  landmark?: string | null;  // max 100 chars
  pincode: string;  // pattern `^[1-9]\d{5}$`
}
```

**Response `200`**

```ts
{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
  } | null;
  place: PlaceRef | null;
  logo: Media | null;
  signboardPhoto: Media | null;
  bannerImage: Media | null;
  photos: Media[];
  location: LatLng | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  timings: ShopTimings | null;
  whatsapp: string | null;
  landline: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  deliveryAddonActive: boolean;
  deliveryLive: boolean;
  itemsEnabled: boolean;
  followerCount: number;
  statusCard: {
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    wizardStep: number;
    missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
  };
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **422** — OUTSIDE_SERVICE_AREA (outside India)

---

<a id="put-shop-photos"></a>
##### `PUT /shop/photos`

**Wizard step 3 (Photos): shop-front photo (required), banner, gallery**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

Send the keys returned by POST /shop/uploads after each upload succeeds.

**Request body**

```ts
{
  signboardPhoto?: string | null;  // 1–300 chars
  bannerImage?: string | null;  // 1–300 chars
  photos?: string[];  // max 8 items; default []; each: 1–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
  } | null;
  place: PlaceRef | null;
  logo: Media | null;
  signboardPhoto: Media | null;
  bannerImage: Media | null;
  photos: Media[];
  location: LatLng | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  timings: ShopTimings | null;
  whatsapp: string | null;
  landline: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  deliveryAddonActive: boolean;
  deliveryLive: boolean;
  itemsEnabled: boolean;
  followerCount: number;
  statusCard: {
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    wizardStep: number;
    missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
  };
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **422** — MEDIA_INVALID

---

<a id="put-shop-contact"></a>
##### `PUT /shop/contact`

**Wizard step 4 (Timings and contact)**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  timings: ShopTimings;
  whatsapp: string;
  landline?: string | null;  // pattern `^\+?[0-9][0-9\s-]{5,18}$`
}
```

**Response `200`**

```ts
{
  id: string;
  slug: string;
  name: string;
  description: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
  } | null;
  place: PlaceRef | null;
  logo: Media | null;
  signboardPhoto: Media | null;
  bannerImage: Media | null;
  photos: Media[];
  location: LatLng | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  timings: ShopTimings | null;
  whatsapp: string | null;
  landline: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  deliveryAddonActive: boolean;
  deliveryLive: boolean;
  itemsEnabled: boolean;
  followerCount: number;
  statusCard: {
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    wizardStep: number;
    missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
  };
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

<a id="get-shop-delivery"></a>
##### `GET /shop/delivery`

**Delivery add-on status and delivery settings**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

addon.active = false: show "Choose a package with Delivery" instead of the form. Orders are home delivery only.

**Response `200`**

```ts
{
  addon: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
    availableOnPlan: boolean;
  };
  enabled: boolean;
  live: boolean;
  radiusM: number | null;
  fee: number | null;
  minOrderValue: number | null;
  freeDeliveryAbove: number | null;
  timeMinMinutes: number | null;
  timeMaxMinutes: number | null;
  hours: TimeRange | null;
}
```

---

<a id="put-shop-delivery"></a>
##### `PUT /shop/delivery`

**Save delivery settings (only with an active Delivery add-on)**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

On/off, delivery hours, time to deliver, distance (max 30 km), fee, minimum order, free delivery above.

**Request body**

```ts
{
  enabled: boolean;
  radiusM: number;  // int; 500–30000
  fee?: number;  // int; 0–10000000; default 0
  minOrderValue?: number | null;  // int; 0–10000000
  freeDeliveryAbove?: number | null;  // int; 0–10000000
  timeMinMinutes: number;  // int; 5–600
  timeMaxMinutes: number;  // int; 5–600
  hours?: TimeRange | null;
}
```

**Response `200`**

```ts
{
  addon: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
    availableOnPlan: boolean;
  };
  enabled: boolean;
  live: boolean;
  radiusM: number | null;
  fee: number | null;
  minOrderValue: number | null;
  freeDeliveryAbove: number | null;
  timeMinMinutes: number | null;
  timeMaxMinutes: number | null;
  hours: TimeRange | null;
}
```

**Documented errors**

- **403** — DELIVERY_ADDON_REQUIRED { availableOnPlan }

---

<a id="post-shop-uploads"></a>
##### `POST /shop/uploads`

**Get a pre-signed URL to upload a shop image**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

PUT the file to uploadUrl with the given headers (exactly `size` bytes), then send the key to POST /shop/uploads/confirm.

**Request body**

```ts
{
  kind: "logo" | "signboard" | "banner" | "photo" | "item" | "poster" | "area_banner";
  contentType: "image/jpeg" | "image/png" | "image/webp";
  size: number;  // int; 0–10485760
}
```

**Response `200`**

```ts
{
  key: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}
```

---

<a id="post-shop-uploads-confirm"></a>
##### `POST /shop/uploads/confirm`

**Check and prepare an uploaded shop image**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

After the PUT: the server checks it is a real picture, turns it upright, removes hidden data (GPS) and makes WebP sizes. Save the returned key in the matching step.

**Request body**

```ts
{
  key: string;  // 1–300 chars
}
```

**Response `200`**

```ts
{
  key: string;
  url: string;
  sizes: {
    sm: string;
    md: string;
    lg: string;
  };
}
```

**Documented errors**

- **422** — MEDIA_INVALID { field, reason }
- **503** — MEDIA_NOT_READY: try again

---

<a id="post-shop-publish"></a>
##### `POST /shop/publish`

**Wizard step 6: "Publish my shop"**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

Moves setting_up → going_live; the shop goes live automatically after the wait (default 1 hour). No admin approval.

**Request body**

```ts
{
  acceptTerms: true;
}
```

**Response `200`**

```ts
{
  status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
  statusReason: string | null;
  wizardStep: number;
  missing: Array<"name" | "category" | "location" | "timings" | "whatsapp">;
  publishedAt: string | null;  // ISO date-time
  goLiveAt: string | null;  // ISO date-time
  wentLiveAt: string | null;  // ISO date-time
}
```

**Documented errors**

- **409** — SHOP_ALREADY_PUBLISHED
- **422** — SHOP_INCOMPLETE { missing }

---

#### Tag: shop dashboard / staff

<a id="get-shop-staff"></a>
##### `GET /shop/staff`

**Staff logins and the plan limit**

🏪 **Shop dashboard** — permission `shop.staff` (MANAGE_STAFF): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  staff: {
    id: string;
    name: string | null;
    loginId: string;
    status: "active" | "disabled";
    hasLoggedIn: boolean;
    addedAt: string;  // ISO date-time
  }[];
  limit: {
    max: number;
    active: number;
  };
}
```

---

<a id="post-shop-staff"></a>
##### `POST /shop/staff`

**Create a staff login**

🏪 **Shop dashboard** — permission `shop.staff` (MANAGE_STAFF): **owner only** (staff get `FORBIDDEN`).

A shop-only login with no phone or email. Returns the login ID ("ravi@<shop slug>") and a temporary password, shown only this once: the owner hands them over, and the staff member logs in at POST /auth/staff/login and chooses their own password.

**Request body**

```ts
{
  name: string;  // 1–80 chars
  username?: string;  // pattern `^[a-z][a-z0-9]{1,19}$`
}
```

**Response `201`**

```ts
{
  staff: {
    id: string;
    name: string | null;
    loginId: string;
    status: "active" | "disabled";
    hasLoggedIn: boolean;
    addedAt: string;  // ISO date-time
  };
  temporaryPassword: string;
}
```

**Documented errors**

- **403** — PLAN_LIMIT_REACHED { resource, limit, plan }
- **409** — STAFF_USERNAME_TAKEN { field: username }

---

<a id="post-shop-staff-staffid-reset-password"></a>
##### `POST /shop/staff/{staffId}/reset-password`

**New temporary password (forgotten password)**

🏪 **Shop dashboard** — permission `shop.staff` (MANAGE_STAFF): **owner only** (staff get `FORBIDDEN`).

Unlocks the login, logs the staff member out everywhere, and asks for a new password at their next login.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `staffId` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  staff: {
    id: string;
    name: string | null;
    loginId: string;
    status: "active" | "disabled";
    hasLoggedIn: boolean;
    addedAt: string;  // ISO date-time
  };
  temporaryPassword: string;
}
```

---

<a id="delete-shop-staff-staffid"></a>
##### `DELETE /shop/staff/{staffId}`

**Remove a staff login; their access ends at once**

🏪 **Shop dashboard** — permission `shop.staff` (MANAGE_STAFF): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `staffId` | `string` | yes |  |

**Response `204`** — no content.

---

#### Tag: shop dashboard / items

<a id="get-shop-items"></a>
##### `GET /shop/items`

**Items, hidden ones too; offer items first; 50 per page**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

itemsEnabled is false unless the shop takes delivery orders (active Delivery add-on, delivery on): items are then read-only and hidden from customers. total and limit: a shop has at most `limit` items, the admin setting maxItemsPerShop (default 2,000; LIM-15).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `page` | `number` | no | int; 1–1000; default 1 |

**Response `200`**

```ts
{
  items: {
    id: string;
    name: string;
    description: string | null;
    category: string | null;
    photo: Media | null;
    price: number;
    offerPrice: number | null;
    discountPercent: number | null;
    isOfferItem: boolean;
    inStock: boolean;
    isHidden: boolean;
    createdAt: string;  // ISO date-time
    updatedAt: string;  // ISO date-time
  }[];
  page: number;
  hasMore: boolean;
  total: number;
  limit: number;
  itemsEnabled: boolean;
}
```

---

<a id="post-shop-items"></a>
##### `POST /shop/items`

**Add an item (shops that take orders only)**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

ITEMS_NEED_ORDERS unless the shop takes delivery orders (active Delivery add-on, delivery on). ITEMS_LIMIT_REACHED at the maxItemsPerShop setting (default 2,000). An offer price lists the item first (S-07).

**Request body**

```ts
{
  name: string;  // 1–100 chars
  description?: string | null;  // max 500 chars
  category?: string | null;  // max 50 chars
  price: number;  // int; 0–100000000
  offerPrice?: number | null;  // int; > 0; ≤ 100000000
  inStock?: boolean;  // default true
  isHidden?: boolean;  // default false
  photo?: string | null;  // 1–300 chars
}
```

**Response `201`**

```ts
{
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  photo: Media | null;
  price: number;
  offerPrice: number | null;
  discountPercent: number | null;
  isOfferItem: boolean;
  inStock: boolean;
  isHidden: boolean;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **403** — ITEMS_NEED_ORDERS

---

<a id="put-shop-items-id"></a>
##### `PUT /shop/items/{id}`

**Replace an item (edit, hide with isHidden, in stock on/off)**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  name: string;  // 1–100 chars
  description?: string | null;  // max 500 chars
  category?: string | null;  // max 50 chars
  price: number;  // int; 0–100000000
  offerPrice?: number | null;  // int; > 0; ≤ 100000000
  inStock?: boolean;  // default true
  isHidden?: boolean;  // default false
  photo?: string | null;  // 1–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  photo: Media | null;
  price: number;
  offerPrice: number | null;
  discountPercent: number | null;
  isOfferItem: boolean;
  inStock: boolean;
  isHidden: boolean;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

<a id="post-shop-items-import"></a>
##### `POST /shop/items/import`

**Bulk add items (CSV parsed in the browser), up to 200 rows; all or nothing**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

**Request body**

```ts
{
  items: {
    name: string;  // 1–100 chars
    description?: string | null;  // max 500 chars
    category?: string | null;  // max 50 chars
    price: number;  // int; 0–100000000
    offerPrice?: number | null;  // int; > 0; ≤ 100000000
    inStock?: boolean;  // default true
    isHidden?: boolean;  // default false
  }[];  // 1–200 items
}
```

**Response `201`**

```ts
{
  created: number;
}
```

---

<a id="post-shop-catalog-uploads"></a>
##### `POST /shop/catalog/uploads`

**Pre-signed URL for an item photo or an offer photo (kind poster, 1 to 3 per offer)**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

PUT the file there with the headers, then send the key to POST /shop/catalog/uploads/confirm.

**Request body**

```ts
{
  kind: "item" | "poster";
  contentType: "image/jpeg" | "image/png" | "image/webp";
  size: number;  // int; 0–10485760
}
```

**Response `201`**

```ts
{
  key: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}
```

---

<a id="post-shop-catalog-uploads-confirm"></a>
##### `POST /shop/catalog/uploads/confirm`

**Check and prepare an uploaded item or offer photo**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

After the PUT. Save the returned key on the item or offer.

**Request body**

```ts
{
  key: string;  // 1–300 chars
}
```

**Response `200`**

```ts
{
  key: string;
  url: string;
  sizes: {
    sm: string;
    md: string;
    lg: string;
  };
}
```

**Documented errors**

- **422** — MEDIA_INVALID { field, reason }
- **503** — MEDIA_NOT_READY: try again

---

#### Tag: shop dashboard / offers

<a id="get-shop-offers"></a>
##### `GET /shop/offers`

**Offers with their state and coupon, 50 per page**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

Drafts, live, scheduled and paused offers first, then ended and removed ones; newest first inside each (LIM-15).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `page` | `number` | no | int; 1–1000; default 1 |

**Response `200`**

```ts
{
  offers: {
    id: string;
    title: string;
    poster: Media | null;
    images: Media[];
    likeCount: number;
    discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
    discountValue: number | null;
    buyQty: number | null;
    getQty: number | null;
    discountLabel: string;
    terms: string | null;
    validFrom: string;  // ISO date-time
    validTo: string;  // ISO date-time
    state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
    statusReason: string | null;
    items: {
      id: string;
      name: string;
    }[];
    coupon: {
      id: string;
      totalLimit: number;
      claimedCount: number;
      redeemedCount: number;
      remaining: number;
      expiresAt: string;  // ISO date-time
      isActive: boolean;
    } | null;
    locked: boolean;
    publishedAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
    updatedAt: string;  // ISO date-time
  }[];
  page: number;
  hasMore: boolean;
}
```

---

<a id="post-shop-offers"></a>
##### `POST /shop/offers`

**Create an offer (as a draft). Needs a paid plan**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

Needs 1 to 3 photos: upload each with POST /shop/catalog/uploads (kind poster) and send the keys in `images`, cover first. A draft doesn't count against the plan's live offers; publishing does.

**Request body**

```ts
{
  title: string;  // 3–100 chars
  images: string[];  // max 3 items; each: 1–300 chars
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue?: number | null;  // int; > 0
  buyQty?: number | null;  // int; 1–99
  getQty?: number | null;  // int; 1–99
  terms?: string | null;  // max 1000 chars
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  itemIds?: string[];  // max 50 items; default []; each: uuid
}
```

**Response `201`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
  discountLabel: string;
  terms: string | null;
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
  statusReason: string | null;
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    totalLimit: number;
    claimedCount: number;
    redeemedCount: number;
    remaining: number;
    expiresAt: string;  // ISO date-time
    isActive: boolean;
  } | null;
  locked: boolean;
  publishedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **403** — PLAN_LIMIT_REACHED { resource: offer, limit: 0 } on Free
- **422** — OFFER_IMAGE_REQUIRED: no photo; MEDIA_INVALID: a key not uploaded for this shop

---

<a id="put-shop-offers-id"></a>
##### `PUT /shop/offers/{id}`

**Edit an offer**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

Needs 1 to 3 photos (OFFER_IMAGE_REQUIRED). Once its coupon is claimed, only the title, photos and linked items can change.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  title: string;  // 3–100 chars
  images: string[];  // max 3 items; each: 1–300 chars
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue?: number | null;  // int; > 0
  buyQty?: number | null;  // int; 1–99
  getQty?: number | null;  // int; 1–99
  terms?: string | null;  // max 1000 chars
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  itemIds?: string[];  // max 50 items; default []; each: uuid
}
```

**Response `200`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
  discountLabel: string;
  terms: string | null;
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
  statusReason: string | null;
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    totalLimit: number;
    claimedCount: number;
    redeemedCount: number;
    remaining: number;
    expiresAt: string;  // ISO date-time
    isActive: boolean;
  } | null;
  locked: boolean;
  publishedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — OFFER_LOCKED or OFFER_STATE_INVALID

---

<a id="post-shop-offers-id-publish"></a>
##### `POST /shop/offers/{id}/publish`

**Publish (draft or paused → active)**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

Takes one of the package's live-offer slots (Package.maxOffers, set by the admin per package; defaults 5-post 5, Basic 10, Premium 80). Live = published and not past its end date; drafts, paused and ended offers don't count.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
  discountLabel: string;
  terms: string | null;
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
  statusReason: string | null;
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    totalLimit: number;
    claimedCount: number;
    redeemedCount: number;
    remaining: number;
    expiresAt: string;  // ISO date-time
    isActive: boolean;
  } | null;
  locked: boolean;
  publishedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **403** — PLAN_LIMIT_REACHED { resource: offer | coupon, limit }

---

<a id="post-shop-offers-id-pause"></a>
##### `POST /shop/offers/{id}/pause`

**Pause a published offer**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
  discountLabel: string;
  terms: string | null;
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
  statusReason: string | null;
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    totalLimit: number;
    claimedCount: number;
    redeemedCount: number;
    remaining: number;
    expiresAt: string;  // ISO date-time
    isActive: boolean;
  } | null;
  locked: boolean;
  publishedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

<a id="post-shop-offers-id-end"></a>
##### `POST /shop/offers/{id}/end`

**End the offer for good (claimed coupons stay valid)**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
  discountLabel: string;
  terms: string | null;
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
  statusReason: string | null;
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    totalLimit: number;
    claimedCount: number;
    redeemedCount: number;
    remaining: number;
    expiresAt: string;  // ISO date-time
    isActive: boolean;
  } | null;
  locked: boolean;
  publishedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

<a id="put-shop-offers-id-coupon"></a>
##### `PUT /shop/offers/{id}/coupon`

**Switch the coupon on or change it**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

One per user. After the first claim the limit can only go up.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  totalLimit: number;  // int; 1–100000
  expiresAt?: string;  // ISO date-time
}
```

**Response `200`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
  discountLabel: string;
  terms: string | null;
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
  statusReason: string | null;
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    totalLimit: number;
    claimedCount: number;
    redeemedCount: number;
    remaining: number;
    expiresAt: string;  // ISO date-time
    isActive: boolean;
  } | null;
  locked: boolean;
  publishedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **403** — PLAN_LIMIT_REACHED { resource: coupon }

---

<a id="delete-shop-offers-id-coupon"></a>
##### `DELETE /shop/offers/{id}/coupon`

**Switch the coupon off (claimed coupons stay valid)**

🏪 **Shop dashboard** — permission `shop.catalog` (MANAGE_CATALOG): owner or staff.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  title: string;
  poster: Media | null;
  images: Media[];
  likeCount: number;
  discountType: "percent" | "flat" | "buy_x_get_y" | "free_item";
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
  discountLabel: string;
  terms: string | null;
  validFrom: string;  // ISO date-time
  validTo: string;  // ISO date-time
  state: "draft" | "scheduled" | "live" | "paused" | "expired" | "ended" | "removed";
  statusReason: string | null;
  items: {
    id: string;
    name: string;
  }[];
  coupon: {
    id: string;
    totalLimit: number;
    claimedCount: number;
    redeemedCount: number;
    remaining: number;
    expiresAt: string;  // ISO date-time
    isActive: boolean;
  } | null;
  locked: boolean;
  publishedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
}
```

---

#### Tag: shop dashboard / banners

<a id="get-shop-banners"></a>
##### `GET /shop/banners`

**All banners, newest first, with their state and the banners in use / allowed**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  banners: {
    id: string;
    image: Media;
    offer: {
      id: string;
      title: string;
    } | null;
    startsAt: string;
    endsAt: string;
    status: "pending_review" | "active" | "paused" | "rejected" | "removed";
    state: "pending_review" | "active" | "paused" | "rejected" | "removed" | "scheduled" | "ended";
    statusReason: string | null;
    reviewedAt: string | null;
    createdAt: string;
  }[];
  usage: Usage;
}
```

---

<a id="post-shop-banners"></a>
##### `POST /shop/banners`

**Add a banner; it waits for review**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

Upload a 1600 × 600 image with POST /shop/uploads (kind area_banner) and send its key. Optionally open one of your current offers (the banner must end by the offer’s end). Runs up to 30 days. Shows at the top of the feed for people near your shop (within the bannerReachKm setting, default 10 km) once a manager approves it.

**Request body**

```ts
{
  image: string;  // 1–300 chars
  offerId?: string | null;  // uuid
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
}
```

**Response `201`**

```ts
{
  id: string;
  image: Media;
  offer: {
    id: string;
    title: string;
  } | null;
  startsAt: string;
  endsAt: string;
  status: "pending_review" | "active" | "paused" | "rejected" | "removed";
  state: "pending_review" | "active" | "paused" | "rejected" | "removed" | "scheduled" | "ended";
  statusReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
}
```

**Documented errors**

- **403** — PLAN_LIMIT_REACHED { resource: banner, limit } (limit 0 unless Premium); SHOP_SUSPENDED
- **422** — MEDIA_INVALID: the image key

---

<a id="put-shop-banners-id"></a>
##### `PUT /shop/banners/{id}`

**Change a banner; it goes back to review**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

Waiting, approved or rejected banners only; not once paused, removed or ended.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  image: string;  // 1–300 chars
  offerId?: string | null;  // uuid
  startsAt: string;  // ISO date-time
  endsAt: string;  // ISO date-time
}
```

**Response `200`**

```ts
{
  id: string;
  image: Media;
  offer: {
    id: string;
    title: string;
  } | null;
  startsAt: string;
  endsAt: string;
  status: "pending_review" | "active" | "paused" | "rejected" | "removed";
  state: "pending_review" | "active" | "paused" | "rejected" | "removed" | "scheduled" | "ended";
  statusReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
}
```

**Documented errors**

- **409** — BANNER_STATE_INVALID { status }

---

<a id="post-shop-banners-id-end"></a>
##### `POST /shop/banners/{id}/end`

**Stop showing the banner now (frees its slot)**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  id: string;
  image: Media;
  offer: {
    id: string;
    title: string;
  } | null;
  startsAt: string;
  endsAt: string;
  status: "pending_review" | "active" | "paused" | "rejected" | "removed";
  state: "pending_review" | "active" | "paused" | "rejected" | "removed" | "scheduled" | "ended";
  statusReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
}
```

---

#### Tag: shop dashboard / redeem

<a id="post-shop-redeem-preview"></a>
##### `POST /shop/redeem/preview`

**Look up a typed code or scanned QR before confirming**

🏪 **Shop dashboard** — permission `shop.redeem` (REDEEM_COUPONS): owner or staff.

**Request body**

```ts
{
  code: string;  // 6–64 chars
}
```

**Response `200`**

```ts
{
  claimId: string;
  code: string;
  status: "active" | "redeemed" | "expired";
  customerFirstName: string | null;
  offer: {
    id: string;
    title: string;
    discountLabel: string;
    terms: string | null;
  };
  expiresAt: string;  // ISO date-time
  redeemedAt: string | null;  // ISO date-time
}
```

**Documented errors**

- **404** — NOT_YOUR_COUPON

---

<a id="post-shop-redeem"></a>
##### `POST /shop/redeem`

**Redeem (one tap). A second try fails with ALREADY_REDEEMED**

🏪 **Shop dashboard** — permission `shop.redeem` (REDEEM_COUPONS): owner or staff.

**Request body**

```ts
{
  code: string;  // 6–64 chars
}
```

**Response `200`**

```ts
{
  claimId: string;
  code: string;
  customerFirstName: string | null;
  offerTitle: string;
  discountLabel: string;
  redeemedAt: string;  // ISO date-time
  redeemedBy: string | null;
}
```

**Documented errors**

- **409** — ALREADY_REDEEMED or COUPON_EXPIRED

---

<a id="get-shop-redeem-recent"></a>
##### `GET /shop/redeem/recent`

**The last 20 redemptions**

🏪 **Shop dashboard** — permission `shop.redeem` (REDEEM_COUPONS): owner or staff.

**Response `200`**

```ts
{
  redemptions: {
    claimId: string;
    code: string;
    customerFirstName: string | null;
    offerTitle: string;
    discountLabel: string;
    redeemedAt: string;  // ISO date-time
    redeemedBy: string | null;
  }[];
}
```

---

#### Tag: shop dashboard / orders

<a id="get-shop-orders"></a>
##### `GET /shop/orders`

**Orders, newest first; filter by status (or active) and dates**

🏪 **Shop dashboard** — permission `shop.orders` (HANDLE_ORDERS): owner or staff.

`counts` gives the board badges: new (placed) and all in-progress orders.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"all" \| "active" \| "placed" \| "accepted" \| "preparing" \| "out_for_delivery" \| "delivered" \| "rejected" \| "cancelled"` | no | default "all" |
| `from` | `string` | no | YYYY-MM-DD |
| `to` | `string` | no | YYYY-MM-DD |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 30 |

**Response `200`**

```ts
{
  orders: {
    id: string;
    number: number;
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    statusReason: string | null;
    subtotal: number;
    deliveryFee: number;
    total: number;
    paymentMethod: "cash_on_delivery";
    createdAt: string;  // ISO date-time
    customer: {
      name: string | null;
      phone: string | null;
    };
    area: string | null;
    itemCount: number;
    nextStatuses: Array<"placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled">;
  }[];
  nextCursor: string | null;
  counts: {
    placed: number;
    active: number;
  };
}
```

---

<a id="get-shop-orders-id"></a>
##### `GET /shop/orders/{id}`

**Order detail: items, customer name and phone, address, timeline**

🏪 **Shop dashboard** — permission `shop.orders` (HANDLE_ORDERS): owner or staff.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  number: number;
  status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
  statusReason: string | null;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: "cash_on_delivery";
  createdAt: string;  // ISO date-time
  customer: {
    name: string | null;
    phone: string | null;
  };
  area: string | null;
  itemCount: number;
  nextStatuses: Array<"placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled">;
  items: {
    itemId: string | null;
    name: string;
    price: number;
    quantity: number;
    lineTotal: number;
  }[];
  note: string | null;
  address: {
    label: string;
    line: string | null;
    landmark: string | null;
    area: string | null;
    pincode: string | null;
    lat: number;
    lng: number;
  } | null;
  timeline: {
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    at: string;  // ISO date-time
    reason: string | null;
    by: "customer" | "shop" | "adsapp" | null;
  }[];
}
```

---

<a id="post-shop-orders-id-status"></a>
##### `POST /shop/orders/{id}/status`

**Accept, reject, preparing, out for delivery, delivered or cancel**

🏪 **Shop dashboard** — permission `shop.orders` (HANDLE_ORDERS): owner or staff.

Forward only (see nextStatuses). Reject and cancel need a reason for the customer.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  status: "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
  reason?: string | null;  // 3–200 chars
}
```

**Response `200`**

```ts
{
  id: string;
  number: number;
  status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
  statusReason: string | null;
  subtotal: number;
  deliveryFee: number;
  total: number;
  paymentMethod: "cash_on_delivery";
  createdAt: string;  // ISO date-time
  customer: {
    name: string | null;
    phone: string | null;
  };
  area: string | null;
  itemCount: number;
  nextStatuses: Array<"placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled">;
  items: {
    itemId: string | null;
    name: string;
    price: number;
    quantity: number;
    lineTotal: number;
  }[];
  note: string | null;
  address: {
    label: string;
    line: string | null;
    landmark: string | null;
    area: string | null;
    pincode: string | null;
    lat: number;
    lng: number;
  } | null;
  timeline: {
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    at: string;  // ISO date-time
    reason: string | null;
    by: "customer" | "shop" | "adsapp" | null;
  }[];
}
```

**Documented errors**

- **409** — ORDER_STATE_INVALID { status, allowed }

---

#### Tag: shop dashboard / appointments

<a id="get-shop-appointments-settings"></a>
##### `GET /shop/appointments/settings`

**Booking settings, weekly sessions and whether customers can book**

🏪 **Shop dashboard** — permission `shop.appointments` (HANDLE_APPOINTMENTS): owner or staff.

**Response `200`**

```ts
{
  enabled: boolean;
  autoApprove: boolean;
  windowMode: "days" | "month_end";
  daysAhead: number;
  schedule: {
    mon?: SessionTimes[];
    tue?: SessionTimes[];
    wed?: SessionTimes[];
    thu?: SessionTimes[];
    fri?: SessionTimes[];
    sat?: SessionTimes[];
    sun?: SessionTimes[];
  };
  open: boolean;
  reason: "package" | "off" | "no_sessions" | "shop_not_live" | null;
  packageActiveUntil: string | null;  // ISO date-time
  frozenDates: string[];
}
```

---

<a id="put-shop-appointments-settings"></a>
##### `PUT /shop/appointments/settings`

**Owner: bookings on/off, auto-approve, how far ahead customers can book**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  enabled?: boolean;
  autoApprove?: boolean;
  windowMode?: "days" | "month_end";
  daysAhead?: number;  // int; 1–30
}
```

**Response `200`**

```ts
{
  enabled: boolean;
  autoApprove: boolean;
  windowMode: "days" | "month_end";
  daysAhead: number;
  schedule: {
    mon?: SessionTimes[];
    tue?: SessionTimes[];
    wed?: SessionTimes[];
    thu?: SessionTimes[];
    fri?: SessionTimes[];
    sat?: SessionTimes[];
    sun?: SessionTimes[];
  };
  open: boolean;
  reason: "package" | "off" | "no_sessions" | "shop_not_live" | null;
  packageActiveUntil: string | null;  // ISO date-time
  frozenDates: string[];
}
```

**Documented errors**

- **403** — APPOINTMENTS_UNAVAILABLE { reason: package }

---

<a id="put-shop-appointments-schedule"></a>
##### `PUT /shop/appointments/schedule`

**Weekly sessions: start, end and minutes per person**

🏪 **Shop dashboard** — permission `shop.appointments` (HANDLE_APPOINTMENTS): owner or staff.

Days that already have tokens or a closed session keep their sessions (`frozenDates`).

**Request body**

```ts
{
  schedule: {
    mon?: SessionTimes[];  // max 4 items; default []
    tue?: SessionTimes[];  // max 4 items; default []
    wed?: SessionTimes[];  // max 4 items; default []
    thu?: SessionTimes[];  // max 4 items; default []
    fri?: SessionTimes[];  // max 4 items; default []
    sat?: SessionTimes[];  // max 4 items; default []
    sun?: SessionTimes[];  // max 4 items; default []
  };
}
```

**Response `200`**

```ts
{
  enabled: boolean;
  autoApprove: boolean;
  windowMode: "days" | "month_end";
  daysAhead: number;
  schedule: {
    mon?: SessionTimes[];
    tue?: SessionTimes[];
    wed?: SessionTimes[];
    thu?: SessionTimes[];
    fri?: SessionTimes[];
    sat?: SessionTimes[];
    sun?: SessionTimes[];
  };
  open: boolean;
  reason: "package" | "off" | "no_sessions" | "shop_not_live" | null;
  packageActiveUntil: string | null;  // ISO date-time
  frozenDates: string[];
}
```

**Documented errors**

- **403** — APPOINTMENTS_UNAVAILABLE { reason: package }

---

<a id="get-shop-appointments"></a>
##### `GET /shop/appointments`

**A day’s sessions with their tokens (exact times and phones)**

🏪 **Shop dashboard** — permission `shop.appointments` (HANDLE_APPOINTMENTS): owner or staff.

`pending` = bookings waiting for approval on any day (menu badge).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `date` | `string` | no | pattern `^\d{4}-\d{2}-\d{2}$` |

**Response `200`**

```ts
{
  date: string;
  sessions: {
    start: string;
    end: string;
    minutes: number;
    firstToken: number;
    lastToken: number;
    tokensLeft: number;
    closed: boolean;
    closedReason: string | null;
    appointments: {
      id: string;
      token: string;
      tokenNumber: number;
      isExtra: boolean;
      expectedAt: string;  // ISO date-time
      window: {
        from: string;  // ISO date-time
        to: string;  // ISO date-time
      };
      name: string;
      phone: string | null;
      source: "online" | "offline";
      status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
      cancelledBy: "customer" | "shop" | "system" | null;
      reason: string | null;
      nextStatuses: Array<"pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show">;
      createdAt: string;  // ISO date-time
    }[];
  }[];
  pending: number;
}
```

---

<a id="post-shop-appointments"></a>
##### `POST /shop/appointments`

**Add a walk-in or phone booking (confirmed at once)**

🏪 **Shop dashboard** — permission `shop.appointments` (HANDLE_APPOINTMENTS): owner or staff.

When every token is taken the answer is SESSION_FULL { canAddExtra: true }: send `extra: true` to give E1, E2 …

**Request body**

```ts
{
  date: string;  // pattern `^\d{4}-\d{2}-\d{2}$`
  sessionStart: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
  name: string;  // 2–60 chars
  phone?: string;
  extra?: boolean;  // default false
}
```

**Response `201`**

```ts
{
  id: string;
  token: string;
  tokenNumber: number;
  isExtra: boolean;
  expectedAt: string;  // ISO date-time
  window: {
    from: string;  // ISO date-time
    to: string;  // ISO date-time
  };
  name: string;
  phone: string | null;
  source: "online" | "offline";
  status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
  cancelledBy: "customer" | "shop" | "system" | null;
  reason: string | null;
  nextStatuses: Array<"pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show">;
  createdAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — SESSION_FULL or SESSION_UNAVAILABLE { reason }

---

<a id="post-shop-appointments-id-status"></a>
##### `POST /shop/appointments/{id}/status`

**Approve, reject, done, no-show or cancel**

🏪 **Shop dashboard** — permission `shop.appointments` (HANDLE_APPOINTMENTS): owner or staff.

See nextStatuses. Done and no-show once the session has started. Reject and cancel need a reason for the customer.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  status: "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
  reason?: string;  // 3–200 chars
}
```

**Response `200`**

```ts
{
  id: string;
  token: string;
  tokenNumber: number;
  isExtra: boolean;
  expectedAt: string;  // ISO date-time
  window: {
    from: string;  // ISO date-time
    to: string;  // ISO date-time
  };
  name: string;
  phone: string | null;
  source: "online" | "offline";
  status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
  cancelledBy: "customer" | "shop" | "system" | null;
  reason: string | null;
  nextStatuses: Array<"pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show">;
  createdAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — APPOINTMENT_STATE_INVALID { status, allowed }

---

<a id="post-shop-appointments-close"></a>
##### `POST /shop/appointments/close`

**Close a session, or the whole day (leave out sessionStart)**

🏪 **Shop dashboard** — permission `shop.appointments` (HANDLE_APPOINTMENTS): owner or staff.

Its tokens are cancelled and the customers told the reason.

**Request body**

```ts
{
  date: string;  // pattern `^\d{4}-\d{2}-\d{2}$`
  sessionStart?: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
  reason: string;  // 3–200 chars
}
```

**Response `200`**

```ts
{
  date: string;
  sessions: {
    start: string;
    end: string;
    minutes: number;
    firstToken: number;
    lastToken: number;
    tokensLeft: number;
    closed: boolean;
    closedReason: string | null;
    appointments: {
      id: string;
      token: string;
      tokenNumber: number;
      isExtra: boolean;
      expectedAt: string;  // ISO date-time
      window: {
        from: string;  // ISO date-time
        to: string;  // ISO date-time
      };
      name: string;
      phone: string | null;
      source: "online" | "offline";
      status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
      cancelledBy: "customer" | "shop" | "system" | null;
      reason: string | null;
      nextStatuses: Array<"pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show">;
      createdAt: string;  // ISO date-time
    }[];
  }[];
  pending: number;
}
```

---

<a id="post-shop-appointments-reopen"></a>
##### `POST /shop/appointments/reopen`

**Open a closed session or day again (cancelled tokens stay cancelled)**

🏪 **Shop dashboard** — permission `shop.appointments` (HANDLE_APPOINTMENTS): owner or staff.

**Request body**

```ts
{
  date: string;  // pattern `^\d{4}-\d{2}-\d{2}$`
  sessionStart?: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
}
```

**Response `200`**

```ts
{
  date: string;
  sessions: {
    start: string;
    end: string;
    minutes: number;
    firstToken: number;
    lastToken: number;
    tokensLeft: number;
    closed: boolean;
    closedReason: string | null;
    appointments: {
      id: string;
      token: string;
      tokenNumber: number;
      isExtra: boolean;
      expectedAt: string;  // ISO date-time
      window: {
        from: string;  // ISO date-time
        to: string;  // ISO date-time
      };
      name: string;
      phone: string | null;
      source: "online" | "offline";
      status: "pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show";
      cancelledBy: "customer" | "shop" | "system" | null;
      reason: string | null;
      nextStatuses: Array<"pending" | "confirmed" | "rejected" | "cancelled" | "completed" | "no_show">;
      createdAt: string;  // ISO date-time
    }[];
  }[];
  pending: number;
}
```

---

#### Tag: shop dashboard / insights

<a id="get-shop-insights"></a>
##### `GET /shop/insights`

**Daily charts: followers, visitors, coupon clicks, item clicks, buyers…**

🏪 **Shop dashboard** — permission `shop.insights` (VIEW_INSIGHTS): **owner only** (staff get `FORBIDDEN`).

range = 7, 30 or 90 days (India time). Each metric has the daily series, the total and the change vs the period before. On Free only followers and visitors; the others are null.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `range` | `number` | no | int; default 30 |

**Response `200`**

```ts
{
  range: number;
  from: string;  // YYYY-MM-DD
  to: string;  // YYYY-MM-DD
  followerCount: number;
  allInsights: boolean;
  metrics: {
    followers: InsightMetric;
    visitors: InsightMetric;
    likes: InsightMetric | null;
    couponClicks: InsightMetric | null;
    itemClicks: InsightMetric | null;
    buyers: InsightMetric | null;
    claims: InsightMetric | null;
    redemptions: InsightMetric | null;
    orders: InsightMetric | null;
  };
}
```

---

<a id="get-shop-insights-offers"></a>
##### `GET /shop/insights/offers`

**Per-offer totals: views, coupon clicks, claims, redemptions, orders**

🏪 **Shop dashboard** — permission `shop.insights` (VIEW_INSIGHTS): **owner only** (staff get `FORBIDDEN`).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `range` | `number` | no | int; default 30 |

**Response `200`**

```ts
{
  range: number;
  from: string;  // YYYY-MM-DD
  to: string;  // YYYY-MM-DD
  offers: {
    offerId: string;
    title: string;
    views: number;
    likes: number;
    couponClicks: number;
    claims: number;
    redemptions: number;
    orders: number;
  }[];
}
```

---

<a id="get-shop-insights-offers-id"></a>
##### `GET /shop/insights/offers/{id}`

**One offer's daily charts**

🏪 **Shop dashboard** — permission `shop.insights` (VIEW_INSIGHTS): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `range` | `number` | no | int; default 30 |

**Response `200`**

```ts
{
  offerId: string;
  title: string;
  range: number;
  from: string;  // YYYY-MM-DD
  to: string;  // YYYY-MM-DD
  metrics: {
    views: InsightMetric;
    likes: InsightMetric;
    couponClicks: InsightMetric;
    claims: InsightMetric;
    redemptions: InsightMetric;
    orders: InsightMetric;
  };
}
```

---

#### Tag: shop dashboard / billing

<a id="get-shop-billing"></a>
##### `GET /shop/billing`

**Current package (level, Delivery, Appointments), subscription and limits used**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  plan: {
    code: "free" | "starter" | "basic" | "premium";
    name: string;
  };
  package: {
    maxOffers: number;
    maxCoupons: number;
    maxBanners: number;
    maxStaff: number;
    maxShopVideos: number;
    priorityRanking: boolean;
    notifyFollowers: boolean;
    allInsights: boolean;
    code: string;
    name: string;
    planCode: "free" | "starter" | "basic" | "premium";
    includesAppointments: boolean;
    includesDelivery: boolean;
    priceMonthly: number;
    priceWithGst: number;
    buyable: boolean;
    whatsappCreditsMonthly: number;
  };
  subscription: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  } | null;
  scheduled: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  } | null;
  delivery: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
  };
  appointments: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
  };
  usage: {
    offers: Usage;
    coupons: Usage;
    banners: Usage;
    staff: Usage;
  };
  paymentsEnabled: boolean;
}
```

---

<a id="post-shop-billing-subscribe"></a>
##### `POST /shop/billing/subscribe`

**Buy or switch to a package: returns what Razorpay Checkout needs**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

One package per shop, e.g. `basic_appointments`. Open Checkout with `razorpaySubscriptionId` and `keyId`, then send its result to POST /shop/billing/verify. A switch takes effect when paid; the old package ends then.

**Request body**

```ts
{
  package: string;  // pattern `^[a-z][a-z0-9_]{1,39}$`
}
```

**Response `201`**

```ts
{
  subscriptionId: string;
  razorpaySubscriptionId: string;
  keyId: string;
  amount: number;
  description: string;
  shortUrl: string | null;
}
```

**Documented errors**

- **409** — ALREADY_SUBSCRIBED or PLAN_UNAVAILABLE
- **503** — PAYMENTS_UNAVAILABLE (Razorpay not set up yet)

---

<a id="post-shop-billing-verify"></a>
##### `POST /shop/billing/verify`

**Confirm Razorpay Checkout's payment; the package starts now**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  razorpayPaymentId: string;  // 1–64 chars
  razorpaySubscriptionId: string;  // 1–64 chars
  razorpaySignature: string;  // 1–256 chars
}
```

**Response `200`**

```ts
{
  plan: {
    code: "free" | "starter" | "basic" | "premium";
    name: string;
  };
  package: {
    maxOffers: number;
    maxCoupons: number;
    maxBanners: number;
    maxStaff: number;
    maxShopVideos: number;
    priorityRanking: boolean;
    notifyFollowers: boolean;
    allInsights: boolean;
    code: string;
    name: string;
    planCode: "free" | "starter" | "basic" | "premium";
    includesAppointments: boolean;
    includesDelivery: boolean;
    priceMonthly: number;
    priceWithGst: number;
    buyable: boolean;
    whatsappCreditsMonthly: number;
  };
  subscription: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  } | null;
  scheduled: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  } | null;
  delivery: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
  };
  appointments: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
  };
  usage: {
    offers: Usage;
    coupons: Usage;
    banners: Usage;
    staff: Usage;
  };
  paymentsEnabled: boolean;
}
```

**Documented errors**

- **400** — PAYMENT_INVALID (signature mismatch)

---

<a id="post-shop-billing-cancel"></a>
##### `POST /shop/billing/cancel`

**Stop renewing the package; it runs to the end of the paid month**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Request body:** none.

**Response `200`**

```ts
{
  plan: {
    code: "free" | "starter" | "basic" | "premium";
    name: string;
  };
  package: {
    maxOffers: number;
    maxCoupons: number;
    maxBanners: number;
    maxStaff: number;
    maxShopVideos: number;
    priorityRanking: boolean;
    notifyFollowers: boolean;
    allInsights: boolean;
    code: string;
    name: string;
    planCode: "free" | "starter" | "basic" | "premium";
    includesAppointments: boolean;
    includesDelivery: boolean;
    priceMonthly: number;
    priceWithGst: number;
    buyable: boolean;
    whatsappCreditsMonthly: number;
  };
  subscription: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  } | null;
  scheduled: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  } | null;
  delivery: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
  };
  appointments: {
    active: boolean;
    activeUntil: string | null;  // ISO date-time
  };
  usage: {
    offers: Usage;
    coupons: Usage;
    banners: Usage;
    staff: Usage;
  };
  paymentsEnabled: boolean;
}
```

**Documented errors**

- **409** — NO_SUBSCRIPTION

---

<a id="get-shop-billing-payments"></a>
##### `GET /shop/billing/payments`

**Payments with their GST invoice numbers, newest first**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  payments: {
    id: string;
    purpose: "subscription" | "banner" | "event" | "whatsapp_recharge";
    description: string;
    status: "created" | "paid" | "failed" | "refunded" | "partially_refunded";
    amount: number;
    gstAmount: number;
    refundedAmount: number;
    method: string | null;
    invoiceNumber: string | null;
    periodStart: string | null;  // ISO date-time
    periodEnd: string | null;  // ISO date-time
    failureReason: string | null;
    paidAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="get-shop-billing-payments-id-invoice"></a>
##### `GET /shop/billing/payments/{id}/invoice`

**The GST invoice as a printable HTML page**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`** — see description.

---

#### Tag: shop dashboard / whatsapp

<a id="get-shop-whatsapp"></a>
##### `GET /shop/whatsapp`

**Alert number, on/off, credits left and why alerts are paused**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  available: boolean;
  enabled: boolean;
  alertNumber: string | null;
  verifiedAt: string | null;  // ISO date-time
  suggestedNumber: string | null;
  deliveryActive: boolean;
  credits: {
    planAllowance: number;
    planUsed: number;
    planLeft: number;
    paid: number;
    total: number;
    month: string;
  };
  pausedReason: "unavailable" | "off" | "no_number" | "no_credits" | null;
}
```

---

<a id="put-shop-whatsapp"></a>
##### `PUT /shop/whatsapp`

**Switch order alerts on or off**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  enabled: boolean;
}
```

**Response `200`**

```ts
{
  available: boolean;
  enabled: boolean;
  alertNumber: string | null;
  verifiedAt: string | null;  // ISO date-time
  suggestedNumber: string | null;
  deliveryActive: boolean;
  credits: {
    planAllowance: number;
    planUsed: number;
    planLeft: number;
    paid: number;
    total: number;
    month: string;
  };
  pausedReason: "unavailable" | "off" | "no_number" | "no_credits" | null;
}
```

**Documented errors**

- **409** — WHATSAPP_NUMBER_NOT_VERIFIED
- **503** — WHATSAPP_UNAVAILABLE

---

<a id="post-shop-whatsapp-number"></a>
##### `POST /shop/whatsapp/number`

**Send a code to the alert number on WhatsApp**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

Then POST /shop/whatsapp/number/verify with the code. OTP limits apply, and at most 5 codes a day per shop.

**Request body**

```ts
{
  phone: string;
}
```

**Response `200`**

```ts
{
  expiresIn: number;
  resendIn: number;
}
```

**Documented errors**

- **503** — WHATSAPP_UNAVAILABLE

---

<a id="post-shop-whatsapp-number-verify"></a>
##### `POST /shop/whatsapp/number/verify`

**Check the code: the number gets order alerts and alerts switch on**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  phone: string;
  code: string;  // pattern `^\d{6}$`
}
```

**Response `200`**

```ts
{
  available: boolean;
  enabled: boolean;
  alertNumber: string | null;
  verifiedAt: string | null;  // ISO date-time
  suggestedNumber: string | null;
  deliveryActive: boolean;
  credits: {
    planAllowance: number;
    planUsed: number;
    planLeft: number;
    paid: number;
    total: number;
    month: string;
  };
  pausedReason: "unavailable" | "off" | "no_number" | "no_credits" | null;
}
```

**Documented errors**

- **400** — OTP_INVALID, OTP_EXPIRED, OTP_TOO_MANY_ATTEMPTS

---

<a id="get-shop-whatsapp-history"></a>
##### `GET /shop/whatsapp/history`

**Credit history, newest first (30 a page)**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `cursor` | `string` | no | uuid |

**Response `200`**

```ts
{
  items: {
    id: string;
    kind: "recharge" | "message" | "refund" | "adjustment";
    source: "plan" | "paid";
    credits: number;
    paidBalanceAfter: number;
    orderId: string | null;
    orderNumber: string | null;
    paymentId: string | null;
    note: string | null;
    createdAt: string;  // ISO date-time
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-shop-whatsapp-packs"></a>
##### `GET /shop/whatsapp/packs`

**Credit packs on sale, with prices incl. GST**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  packs: {
    code: string;
    name: string;
    credits: number;
    price: number;
    priceWithGst: number;
    buyable: boolean;
  }[];
}
```

---

<a id="post-shop-whatsapp-recharge"></a>
##### `POST /shop/whatsapp/recharge`

**Buy a credit pack: returns what Razorpay Checkout needs**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

Open Checkout with `order_id = razorpayOrderId`, then send its result to POST /shop/whatsapp/recharge/verify. The GST invoice is at GET /shop/billing/payments/:paymentId/invoice.

**Request body**

```ts
{
  pack: string;  // pattern `^[a-z][a-z0-9_]{1,39}$`
}
```

**Response `200`**

```ts
{
  paymentId: string;
  razorpayOrderId: string;
  keyId: string;
  amount: number;
  currency: "INR";
  description: string;
  credits: number;
}
```

**Documented errors**

- **409** — WHATSAPP_PACK_UNAVAILABLE
- **503** — PAYMENTS_UNAVAILABLE

---

<a id="post-shop-whatsapp-recharge-verify"></a>
##### `POST /shop/whatsapp/recharge/verify`

**Confirm the payment: the credits are added**

🏪 **Shop dashboard** — permission `shop.billing` (MANAGE_BILLING): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  razorpayOrderId: string;  // 1–64 chars
  razorpayPaymentId: string;  // 1–64 chars
  razorpaySignature: string;  // 1–256 chars
}
```

**Response `200`**

```ts
{
  available: boolean;
  enabled: boolean;
  alertNumber: string | null;
  verifiedAt: string | null;  // ISO date-time
  suggestedNumber: string | null;
  deliveryActive: boolean;
  credits: {
    planAllowance: number;
    planUsed: number;
    planLeft: number;
    paid: number;
    total: number;
    month: string;
  };
  pausedReason: "unavailable" | "off" | "no_number" | "no_credits" | null;
}
```

**Documented errors**

- **400** — PAYMENT_INVALID

---

#### Tag: shop dashboard / videos

<a id="get-shop-videos"></a>
##### `GET /shop/videos`

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  items: {
    id: string;
    youtubeId: string;
    title: string;
    thumbnailUrl: string | null;
    channelName: string;
    caption: string | null;
    placeName: string;
    location: LatLng;
    distanceM: number;
    postedAt: string;  // ISO date-time
    byShop: boolean;
    creator: {
      id: string;
      name: string;
      channelHandle: string;
    } | null;
    shop: CategoryRef | null;
    paidPartnership: boolean;
    status: "live" | "hidden" | "removed" | "unavailable";
    statusReason: string | null;
    hiddenByOwner: boolean;
  }[];
  used: number;
  limit: number;
}
```

---

<a id="post-shop-videos"></a>
##### `POST /shop/videos`

**Add a YouTube Shorts link; placed at the shop’s pin**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  url: string;  // 10–300 chars
  caption?: string | null;  // max 200 chars
}
```

**Response `201`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
  status: "live" | "hidden" | "removed" | "unavailable";
  statusReason: string | null;
  hiddenByOwner: boolean;
}
```

**Documented errors**

- **403** — PLAN_LIMIT_REACHED { resource: shop_video }

---

<a id="patch-shop-videos-id"></a>
##### `PATCH /shop/videos/{id}`

**Edit the caption, or hide / show it (showing takes a plan slot)**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  caption?: string | null;  // max 200 chars
  hidden?: boolean;
}
```

**Response `200`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
  status: "live" | "hidden" | "removed" | "unavailable";
  statusReason: string | null;
  hiddenByOwner: boolean;
}
```

---

<a id="delete-shop-videos-id"></a>
##### `DELETE /shop/videos/{id}`

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `204`** — no content.

---

#### Tag: shop dashboard / reel requests

<a id="post-shop-reel-requests-uploads"></a>
##### `POST /shop/reel-requests/uploads`

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  contentType: "image/jpeg" | "image/png" | "image/webp";
  size: number;  // int; 0–10485760
}
```

**Response `200`**

```ts
{
  key: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresIn: number;
}
```

---

<a id="post-shop-reel-requests-uploads-confirm"></a>
##### `POST /shop/reel-requests/uploads/confirm`

**Check and prepare an uploaded photo**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

After the PUT. Send the returned key in `images`.

**Request body**

```ts
{
  key: string;  // 1–300 chars
}
```

**Response `200`**

```ts
{
  key: string;
  url: string;
  sizes: {
    sm: string;
    md: string;
    lg: string;
  };
}
```

**Documented errors**

- **422** — MEDIA_INVALID { field, reason }
- **503** — MEDIA_NOT_READY: try again

---

<a id="get-shop-reel-requests"></a>
##### `GET /shop/reel-requests`

**My requests with views and Call / WhatsApp taps**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Response `200`**

```ts
{
  items: {
    id: string;
    title: string;
    details: string;
    creatorOffer: string | null;
    images: Media[];
    categories: {
      id: string;
      name: string;
    }[];
    endsAt: string;  // ISO date-time
    state: "open" | "closed" | "removed" | "ended";
    views: number;
    contactTaps: number;
    createdAt: string;  // ISO date-time
  }[];
  openCount: number;
  maxOpen: number;
}
```

---

<a id="post-shop-reel-requests"></a>
##### `POST /shop/reel-requests`

**Ask nearby creators for a reel (free; Adsapp isn’t part of the deal)**

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Request body**

```ts
{
  title: string;  // 3–80 chars
  details: string;  // 10–1000 chars
  creatorOffer?: string | null;  // max 200 chars
  images?: string[];  // max 3 items; default []; each: 1–300 chars
  categoryIds?: string[];  // max 3 items; default []; each: uuid
  endsAt: string;  // ISO date-time
}
```

**Response `200`**

```ts
{
  id: string;
  title: string;
  details: string;
  creatorOffer: string | null;
  images: Media[];
  categories: {
    id: string;
    name: string;
  }[];
  endsAt: string;  // ISO date-time
  state: "open" | "closed" | "removed" | "ended";
  views: number;
  contactTaps: number;
  createdAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — REEL_REQUEST_LIMIT { limit }

---

<a id="put-shop-reel-requests-id"></a>
##### `PUT /shop/reel-requests/{id}`

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  title: string;  // 3–80 chars
  details: string;  // 10–1000 chars
  creatorOffer?: string | null;  // max 200 chars
  images?: string[];  // max 3 items; default []; each: 1–300 chars
  categoryIds?: string[];  // max 3 items; default []; each: uuid
  endsAt: string;  // ISO date-time
}
```

**Response `200`**

```ts
{
  id: string;
  title: string;
  details: string;
  creatorOffer: string | null;
  images: Media[];
  categories: {
    id: string;
    name: string;
  }[];
  endsAt: string;  // ISO date-time
  state: "open" | "closed" | "removed" | "ended";
  views: number;
  contactTaps: number;
  createdAt: string;  // ISO date-time
}
```

---

<a id="delete-shop-reel-requests-id"></a>
##### `DELETE /shop/reel-requests/{id}`

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `204`** — no content.

---

<a id="post-shop-reel-requests-id-close"></a>
##### `POST /shop/reel-requests/{id}/close`

🏪 **Shop dashboard** — permission `shop.profile` (MANAGE_PROFILE): **owner only** (staff get `FORBIDDEN`).

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  id: string;
  title: string;
  details: string;
  creatorOffer: string | null;
  images: Media[];
  categories: {
    id: string;
    name: string;
  }[];
  endsAt: string;  // ISO date-time
  state: "open" | "closed" | "removed" | "ended";
  views: number;
  contactTaps: number;
  createdAt: string;  // ISO date-time
}
```

---

### Admin panel

#### Tag: admin / overview

<a id="get-admin-overview"></a>
##### `GET /admin/overview`

**Dashboard numbers: shops, subscriptions, revenue, orders, coupons, tickets, reports**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Response `200`**

```ts
{
  shops: {
    newLast7Days: number;
    goingLive: number;
    live: number;
    paused: number;
    suspended: number;
  };
  subscriptions: {
    active: number;
    paymentFailed: number;
    expiringIn7Days: number;
  };
  revenueThisMonth: number;
  ordersToday: number;
  ordersWaiting: number;
  couponsClaimedToday: number;
  couponsRedeemedToday: number;
  openTickets: number;
  unassignedTickets: number;
  openReports: number;
  pendingApprovals: number;
}
```

---

<a id="get-admin-lookup"></a>
##### `GET /admin/lookup`

**Find orders, coupons and users by order number, coupon code, phone, email or id**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `q` | `string` | yes | 1–64 chars |

**Response `200`**

```ts
{
  orders: {
    id: string;
    number: number;
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    statusReason: string | null;
    shop: {
      id: string;
      name: string;
    };
    customer: {
      id: string;
      name: string | null;
      phone: string | null;
    };
    items: {
      itemId: string | null;
      name: string;
      price: number;
      quantity: number;
      lineTotal: number;
    }[];
    subtotal: number;
    deliveryFee: number;
    total: number;
    area: string | null;
    timeline: {
      status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
      at: string;  // ISO date-time
      reason: string | null;
      by: "customer" | "shop" | "adsapp" | null;
    }[];
    createdAt: string;  // ISO date-time
  }[];
  coupons: {
    claimId: string;
    code: string;
    status: "active" | "redeemed" | "expired";
    offer: {
      id: string;
      title: string;
    };
    shop: {
      id: string;
      name: string;
    };
    customer: {
      id: string;
      name: string | null;
      phone: string | null;
    };
    claimedAt: string;  // ISO date-time
    expiresAt: string;  // ISO date-time
    redeemedAt: string | null;  // ISO date-time
    redeemedBy: string | null;
  }[];
  users: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
    role: string;
    status: "active" | "blocked" | "deleted";
    canReport: boolean;
    shop: {
      id: string;
      name: string;
    } | null;
    lastLoginAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
}
```

---

#### Tag: admin / accounts

<a id="get-admin-accounts"></a>
##### `GET /admin/accounts`

**Admin accounts below your role, and the roles you can give**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Response `200`**

```ts
{
  accounts: {
    id: string;
    email: string;
    name: string | null;
    role: "super_admin" | "admin" | "manager" | "support";
    status: "invited" | "active" | "disabled";
    createdBy: {
      id: string;
      name: string | null;
      email: string;
    } | null;
    lastLoginAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
  assignableRoles: Array<"admin" | "manager" | "support">;
}
```

---

<a id="post-admin-accounts"></a>
##### `POST /admin/accounts`

**Invite an admin**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

Creates the account (status invited) and emails a 48-hour link to set a password. Roles: only below your own.

**Request body**

```ts
{
  email: string;
  name: string;  // 1–80 chars
  role: "admin" | "manager" | "support";
}
```

**Response `201`**

```ts
{
  account: {
    id: string;
    email: string;
    name: string | null;
    role: "super_admin" | "admin" | "manager" | "support";
    status: "invited" | "active" | "disabled";
    createdBy: {
      id: string;
      name: string | null;
      email: string;
    } | null;
    lastLoginAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  };
  emailSent: boolean;
}
```

**Documented errors**

- **403** — ROLE_NOT_ALLOWED
- **409** — ALREADY_REGISTERED or EMAIL_IN_USE

---

<a id="patch-admin-accounts-id"></a>
##### `PATCH /admin/accounts/{id}`

**Change the name or role (only accounts and roles below your own)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  name?: string;  // 1–80 chars
  role?: "admin" | "manager" | "support";
}
```

**Response `200`**

```ts
{
  id: string;
  email: string;
  name: string | null;
  role: "super_admin" | "admin" | "manager" | "support";
  status: "invited" | "active" | "disabled";
  createdBy: {
    id: string;
    name: string | null;
    email: string;
  } | null;
  lastLoginAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
}
```

**Documented errors**

- **403** — ROLE_NOT_ALLOWED

---

<a id="post-admin-accounts-id-disable"></a>
##### `POST /admin/accounts/{id}/disable`

**Disable: the admin is logged out at once and cannot log in**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  id: string;
  email: string;
  name: string | null;
  role: "super_admin" | "admin" | "manager" | "support";
  status: "invited" | "active" | "disabled";
  createdBy: {
    id: string;
    name: string | null;
    email: string;
  } | null;
  lastLoginAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
}
```

---

<a id="post-admin-accounts-id-enable"></a>
##### `POST /admin/accounts/{id}/enable`

**Enable a disabled admin**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  id: string;
  email: string;
  name: string | null;
  role: "super_admin" | "admin" | "manager" | "support";
  status: "invited" | "active" | "disabled";
  createdBy: {
    id: string;
    name: string | null;
    email: string;
  } | null;
  lastLoginAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
}
```

---

<a id="post-admin-accounts-id-setup-link"></a>
##### `POST /admin/accounts/{id}/setup-link`

**Resend the invite, or send a password-reset link**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

A new link cancels the previous one. The current password keeps working until a new one is set.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body:** none.

**Response `200`**

```ts
{
  emailSent: boolean;
}
```

---

#### Tag: admin / activity log

<a id="get-admin-activity-log"></a>
##### `GET /admin/activity-log`

**Who did what, when**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

Super admin and admin see every entry, a manager sees their own and their support team’s, support sees only their own. Newest first; pass `nextCursor` as `cursor` for older entries.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `actorId` | `string` | no | uuid |
| `action` | `string` | no | 1–80 chars |
| `targetType` | `string` | no | 1–40 chars |
| `targetId` | `string` | no | 1–64 chars |
| `from` | `string` | no | ISO date-time |
| `to` | `string` | no | ISO date-time |
| `cursor` | `string` | no | pattern `^\d{1,18}$` |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  entries: {
    id: string;
    createdAt: string;  // ISO date-time
    action: string;
    actor: {
      id: string;
      name: string | null;
      email: string | null;
      role: string;
    } | null;
    targetType: string;
    targetId: string;
    before: unknown;
    after: unknown;
    ip: string | null;
  }[];
  nextCursor: string | null;
}
```

---

#### Tag: admin / shops

<a id="get-admin-shops"></a>
##### `GET /admin/shops`

**Search and filter shops by name, owner contact, status, plan, pincode, district, state, category; pincodeSuspect=true lists shops whose pin is far from their pincode**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `q` | `string` | no | 1–100 chars |
| `status` | `"setting_up" \| "going_live" \| "live" \| "paused" \| "suspended"` | no |  |
| `plan` | `"free" \| "starter" \| "basic" \| "premium"` | no |  |
| `pincode` | `string` | no | pattern `^[1-9]\d{5}$` |
| `district` | `string` | no | 2–60 chars |
| `state` | `string` | no | 2–60 chars |
| `pincodeSuspect` | `"true" \| "false"` | no |  |
| `categoryId` | `string` | no | uuid |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  shops: {
    id: string;
    name: string;
    slug: string;
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    planCode: "free" | "starter" | "basic" | "premium";
    place: PlaceRef | null;
    pincodeSuspect: boolean;
    category: {
      id: string;
      name: string;
    } | null;
    owner: {
      id: string;
      name: string | null;
      phone: string | null;
      email: string | null;
    };
    signboardPhoto: Media | null;
    location: LatLng | null;
    followerCount: number;
    openReports: number;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-admin-shops-new"></a>
##### `GET /admin/shops/new`

**Waiting to go live (first), live in the last 7 days**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Response `200`**

```ts
{
  waiting: {
    id: string;
    name: string;
    slug: string;
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    planCode: "free" | "starter" | "basic" | "premium";
    place: PlaceRef | null;
    pincodeSuspect: boolean;
    category: {
      id: string;
      name: string;
    } | null;
    owner: {
      id: string;
      name: string | null;
      phone: string | null;
      email: string | null;
    };
    signboardPhoto: Media | null;
    location: LatLng | null;
    followerCount: number;
    openReports: number;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
  recent: {
    id: string;
    name: string;
    slug: string;
    status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
    statusReason: string | null;
    planCode: "free" | "starter" | "basic" | "premium";
    place: PlaceRef | null;
    pincodeSuspect: boolean;
    category: {
      id: string;
      name: string;
    } | null;
    owner: {
      id: string;
      name: string | null;
      phone: string | null;
      email: string | null;
    };
    signboardPhoto: Media | null;
    location: LatLng | null;
    followerCount: number;
    openReports: number;
    publishedAt: string | null;  // ISO date-time
    goLiveAt: string | null;  // ISO date-time
    wentLiveAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="get-admin-shops-id"></a>
##### `GET /admin/shops/{id}`

**Shop profile, subscriptions and counts**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  name: string;
  slug: string;
  status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
  statusReason: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  place: PlaceRef | null;
  pincodeSuspect: boolean;
  category: {
    id: string;
    name: string;
  } | null;
  owner: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  signboardPhoto: Media | null;
  location: LatLng | null;
  followerCount: number;
  openReports: number;
  publishedAt: string | null;  // ISO date-time
  goLiveAt: string | null;  // ISO date-time
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  description: string | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  whatsapp: string | null;
  landline: string | null;
  photos: Media[];
  deliveryAddonUntil: string | null;  // ISO date-time
  deliveryEnabled: boolean;
  subscriptions: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  }[];
  counts: {
    liveOffers: number;
    items: number;
    staff: number;
    ordersLast30Days: number;
    redemptionsLast30Days: number;
    reportsTotal: number;
  };
}
```

---

<a id="patch-admin-shops-id"></a>
##### `PATCH /admin/shops/{id}`

**Edit the shop's details on the owner's request (logged)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  name?: string;  // 2–80 chars
  description?: string | null;  // max 500 chars
  addressLine?: string | null;  // max 200 chars
  landmark?: string | null;  // max 100 chars
  pincode?: string | null;  // pattern `^[1-9]\d{5}$`
  categoryId?: string;  // uuid
  landline?: string | null;  // max 20 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string;
  slug: string;
  status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
  statusReason: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  place: PlaceRef | null;
  pincodeSuspect: boolean;
  category: {
    id: string;
    name: string;
  } | null;
  owner: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  signboardPhoto: Media | null;
  location: LatLng | null;
  followerCount: number;
  openReports: number;
  publishedAt: string | null;  // ISO date-time
  goLiveAt: string | null;  // ISO date-time
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  description: string | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  whatsapp: string | null;
  landline: string | null;
  photos: Media[];
  deliveryAddonUntil: string | null;  // ISO date-time
  deliveryEnabled: boolean;
  subscriptions: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  }[];
  counts: {
    liveOffers: number;
    items: number;
    staff: number;
    ordersLast30Days: number;
    redemptionsLast30Days: number;
    reportsTotal: number;
  };
}
```

---

<a id="post-admin-shops-id-pause"></a>
##### `POST /admin/shops/{id}/pause`

**Pause with a reason; the owner is told**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string;
  slug: string;
  status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
  statusReason: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  place: PlaceRef | null;
  pincodeSuspect: boolean;
  category: {
    id: string;
    name: string;
  } | null;
  owner: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  signboardPhoto: Media | null;
  location: LatLng | null;
  followerCount: number;
  openReports: number;
  publishedAt: string | null;  // ISO date-time
  goLiveAt: string | null;  // ISO date-time
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  description: string | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  whatsapp: string | null;
  landline: string | null;
  photos: Media[];
  deliveryAddonUntil: string | null;  // ISO date-time
  deliveryEnabled: boolean;
  subscriptions: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  }[];
  counts: {
    liveOffers: number;
    items: number;
    staff: number;
    ordersLast30Days: number;
    redemptionsLast30Days: number;
    reportsTotal: number;
  };
}
```

---

<a id="post-admin-shops-id-suspend"></a>
##### `POST /admin/shops/{id}/suspend`

**Suspend (fraud, banned items) with a reason**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string;
  slug: string;
  status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
  statusReason: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  place: PlaceRef | null;
  pincodeSuspect: boolean;
  category: {
    id: string;
    name: string;
  } | null;
  owner: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  signboardPhoto: Media | null;
  location: LatLng | null;
  followerCount: number;
  openReports: number;
  publishedAt: string | null;  // ISO date-time
  goLiveAt: string | null;  // ISO date-time
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  description: string | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  whatsapp: string | null;
  landline: string | null;
  photos: Media[];
  deliveryAddonUntil: string | null;  // ISO date-time
  deliveryEnabled: boolean;
  subscriptions: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  }[];
  counts: {
    liveOffers: number;
    items: number;
    staff: number;
    ordersLast30Days: number;
    redemptionsLast30Days: number;
    reportsTotal: number;
  };
}
```

---

<a id="post-admin-shops-id-restore"></a>
##### `POST /admin/shops/{id}/restore`

**Restore a paused or suspended shop (live at once if it was published)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason?: string | null;  // max 300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string;
  slug: string;
  status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
  statusReason: string | null;
  planCode: "free" | "starter" | "basic" | "premium";
  place: PlaceRef | null;
  pincodeSuspect: boolean;
  category: {
    id: string;
    name: string;
  } | null;
  owner: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
  };
  signboardPhoto: Media | null;
  location: LatLng | null;
  followerCount: number;
  openReports: number;
  publishedAt: string | null;  // ISO date-time
  goLiveAt: string | null;  // ISO date-time
  wentLiveAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  description: string | null;
  addressLine: string | null;
  landmark: string | null;
  pincode: string | null;
  whatsapp: string | null;
  landline: string | null;
  photos: Media[];
  deliveryAddonUntil: string | null;  // ISO date-time
  deliveryEnabled: boolean;
  subscriptions: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
  }[];
  counts: {
    liveOffers: number;
    items: number;
    staff: number;
    ordersLast30Days: number;
    redemptionsLast30Days: number;
    reportsTotal: number;
  };
}
```

---

#### Tag: admin / users

<a id="get-admin-users"></a>
##### `GET /admin/users`

**Search users by name, phone or email**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `q` | `string` | no | 1–100 chars |
| `role` | `"user" \| "owner" \| "staff"` | no |  |
| `status` | `"active" \| "blocked" \| "deleted"` | no |  |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  users: {
    id: string;
    name: string | null;
    phone: string | null;
    email: string | null;
    role: string;
    status: "active" | "blocked" | "deleted";
    canReport: boolean;
    shop: {
      id: string;
      name: string;
    } | null;
    lastLoginAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-admin-users-id"></a>
##### `GET /admin/users/{id}`

**User with recent orders, coupons and follows**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  role: string;
  status: "active" | "blocked" | "deleted";
  canReport: boolean;
  shop: {
    id: string;
    name: string;
  } | null;
  lastLoginAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  counts: {
    orders: number;
    coupons: number;
    follows: number;
    reports: number;
  };
  recentOrders: {
    id: string;
    number: number;
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    total: number;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  recentCoupons: {
    claimId: string;
    code: string;
    status: string;
    offerTitle: string;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  follows: {
    shopId: string;
    name: string;
  }[];
}
```

---

<a id="post-admin-users-id-block"></a>
##### `POST /admin/users/{id}/block`

**Block (logs them out at once)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  role: string;
  status: "active" | "blocked" | "deleted";
  canReport: boolean;
  shop: {
    id: string;
    name: string;
  } | null;
  lastLoginAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  counts: {
    orders: number;
    coupons: number;
    follows: number;
    reports: number;
  };
  recentOrders: {
    id: string;
    number: number;
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    total: number;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  recentCoupons: {
    claimId: string;
    code: string;
    status: string;
    offerTitle: string;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  follows: {
    shopId: string;
    name: string;
  }[];
}
```

---

<a id="post-admin-users-id-unblock"></a>
##### `POST /admin/users/{id}/unblock`

**Unblock**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  role: string;
  status: "active" | "blocked" | "deleted";
  canReport: boolean;
  shop: {
    id: string;
    name: string;
  } | null;
  lastLoginAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  counts: {
    orders: number;
    coupons: number;
    follows: number;
    reports: number;
  };
  recentOrders: {
    id: string;
    number: number;
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    total: number;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  recentCoupons: {
    claimId: string;
    code: string;
    status: string;
    offerTitle: string;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  follows: {
    shopId: string;
    name: string;
  }[];
}
```

---

<a id="post-admin-users-id-delete"></a>
##### `POST /admin/users/{id}/delete`

**Delete on the user's request: removes personal data (not shop owners)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `204`** — no content.

---

<a id="post-admin-users-id-report-option"></a>
##### `POST /admin/users/{id}/report-option`

**Give back (or take away) the report option**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  allowed: boolean;
}
```

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  role: string;
  status: "active" | "blocked" | "deleted";
  canReport: boolean;
  shop: {
    id: string;
    name: string;
  } | null;
  lastLoginAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
  counts: {
    orders: number;
    coupons: number;
    follows: number;
    reports: number;
  };
  recentOrders: {
    id: string;
    number: number;
    status: "placed" | "accepted" | "preparing" | "out_for_delivery" | "delivered" | "rejected" | "cancelled";
    total: number;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  recentCoupons: {
    claimId: string;
    code: string;
    status: string;
    offerTitle: string;
    shopName: string;
    createdAt: string;  // ISO date-time
  }[];
  follows: {
    shopId: string;
    name: string;
  }[];
}
```

---

#### Tag: admin / places

<a id="get-admin-categories"></a>
##### `GET /admin/categories`

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Response `200`**

```ts
{
  categories: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
    sortOrder: number;
    isActive: boolean;
    shopCount: number;
  }[];
}
```

---

<a id="post-admin-categories"></a>
##### `POST /admin/categories`

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Request body**

```ts
{
  name: string;  // 2–60 chars
  slug?: string;  // max 60 chars; pattern `^[a-z0-9]+(?:-[a-z0-9]+)*$`
  icon?: string | null;  // max 40 chars
  sortOrder?: number;  // int; 0–1000; default 0
  isActive?: boolean;  // default true
}
```

**Response `201`**

```ts
{
  id: string;
  name: string;
  slug: string;
  icon: string | null;
  sortOrder: number;
  isActive: boolean;
  shopCount: number;
}
```

---

<a id="put-admin-categories-id"></a>
##### `PUT /admin/categories/{id}`

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  name: string;  // 2–60 chars
  slug?: string;  // max 60 chars; pattern `^[a-z0-9]+(?:-[a-z0-9]+)*$`
  icon?: string | null;  // max 40 chars
  sortOrder?: number;  // int; 0–1000; default 0
  isActive?: boolean;  // default true
}
```

**Response `200`**

```ts
{
  id: string;
  name: string;
  slug: string;
  icon: string | null;
  sortOrder: number;
  isActive: boolean;
  shopCount: number;
}
```

---

#### Tag: admin / moderation

<a id="get-admin-banners"></a>
##### `GET /admin/banners`

**Banners by status (default: waiting for review, oldest first)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"pending_review" \| "active" \| "paused" \| "rejected" \| "removed"` | no | default "pending_review" |
| `shopId` | `string` | no | uuid |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  items: {
    id: string;
    image: Media;
    offer: {
      id: string;
      title: string;
    } | null;
    startsAt: string;
    endsAt: string;
    status: "pending_review" | "active" | "paused" | "rejected" | "removed";
    state: "pending_review" | "active" | "paused" | "rejected" | "removed" | "scheduled" | "ended";
    statusReason: string | null;
    reviewedAt: string | null;
    createdAt: string;
    shop: {
      id: string;
      name: string;
      slug: string;
      status: string;
      packageName: string;
      premium: boolean;
    };
    reviewedBy: {
      id: string;
      name: string | null;
    } | null;
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-admin-banners-id"></a>
##### `GET /admin/banners/{id}`

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  image: Media;
  offer: {
    id: string;
    title: string;
  } | null;
  startsAt: string;
  endsAt: string;
  status: "pending_review" | "active" | "paused" | "rejected" | "removed";
  state: "pending_review" | "active" | "paused" | "rejected" | "removed" | "scheduled" | "ended";
  statusReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
  shop: {
    id: string;
    name: string;
    slug: string;
    status: string;
    packageName: string;
    premium: boolean;
  };
  reviewedBy: {
    id: string;
    name: string | null;
  } | null;
}
```

---

<a id="post-admin-banners-id-action"></a>
##### `POST /admin/banners/{id}/action`

**Approve, reject, pause, restore or remove**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

approve / reject: waiting banners; pause: approved; restore: paused; remove: any but removed (for good). A reason is required except to approve or restore. The owner is told.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  action: "approve" | "reject" | "pause" | "restore" | "remove";
  reason?: string | null;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  image: Media;
  offer: {
    id: string;
    title: string;
  } | null;
  startsAt: string;
  endsAt: string;
  status: "pending_review" | "active" | "paused" | "rejected" | "removed";
  state: "pending_review" | "active" | "paused" | "rejected" | "removed" | "scheduled" | "ended";
  statusReason: string | null;
  reviewedAt: string | null;
  createdAt: string;
  shop: {
    id: string;
    name: string;
    slug: string;
    status: string;
    packageName: string;
    premium: boolean;
  };
  reviewedBy: {
    id: string;
    name: string | null;
  } | null;
}
```

**Documented errors**

- **409** — BANNER_STATE_INVALID { status }

---

<a id="get-admin-moderation-videos"></a>
##### `GET /admin/moderation/videos`

**Reported videos, most reporters first (view=all: every video)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `view` | `"open" \| "all"` | no | default "open" |
| `status` | `"live" \| "hidden" \| "removed" \| "unavailable"` | no |  |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  items: {
    id: string;
    youtubeId: string;
    title: string;
    thumbnailUrl: string | null;
    channelName: string;
    caption: string | null;
    placeName: string;
    location: LatLng;
    distanceM: number;
    postedAt: string;  // ISO date-time
    byShop: boolean;
    creator: {
      id: string;
      name: string;
      channelHandle: string;
    } | null;
    shop: CategoryRef | null;
    paidPartnership: boolean;
    status: "live" | "hidden" | "removed" | "unavailable";
    statusReason: string | null;
    hiddenByOwner: boolean;
    poster: {
      id: string;
      name: string | null;
      canPostVideos: boolean;
    };
    openReports: number;
    reporters: number;
    reasons: Record<string, number>;
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-admin-moderation-videos-id"></a>
##### `GET /admin/moderation/videos/{id}`

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
  status: "live" | "hidden" | "removed" | "unavailable";
  statusReason: string | null;
  hiddenByOwner: boolean;
  poster: {
    id: string;
    name: string | null;
    canPostVideos: boolean;
  };
  openReports: number;
  reporters: number;
  reasons: Record<string, number>;
  reports: {
    id: string;
    reason: string;
    note: string | null;
    status: string;
    reporter: {
      id: string;
      name: string | null;
    };
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="put-admin-moderation-videos-id"></a>
##### `PUT /admin/moderation/videos/{id}`

**Correct the place or the shop tag**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  location: LatLng;
  placeName: string;  // 2–80 chars
  shopId: string | null;  // uuid
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
  status: "live" | "hidden" | "removed" | "unavailable";
  statusReason: string | null;
  hiddenByOwner: boolean;
  poster: {
    id: string;
    name: string | null;
    canPostVideos: boolean;
  };
  openReports: number;
  reporters: number;
  reasons: Record<string, number>;
  reports: {
    id: string;
    reason: string;
    note: string | null;
    status: string;
    reporter: {
      id: string;
      name: string | null;
    };
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-admin-moderation-videos-id-action"></a>
##### `POST /admin/moderation/videos/{id}/action`

**Dismiss reports, hide, restore, remove, or stop / allow the poster posting**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

Settles open reports; the poster and reporters are told.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  action: "dismiss" | "hide" | "restore" | "remove" | "block_poster" | "unblock_poster";
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  youtubeId: string;
  title: string;
  thumbnailUrl: string | null;
  channelName: string;
  caption: string | null;
  placeName: string;
  location: LatLng;
  distanceM: number;
  postedAt: string;  // ISO date-time
  byShop: boolean;
  creator: {
    id: string;
    name: string;
    channelHandle: string;
  } | null;
  shop: CategoryRef | null;
  paidPartnership: boolean;
  status: "live" | "hidden" | "removed" | "unavailable";
  statusReason: string | null;
  hiddenByOwner: boolean;
  poster: {
    id: string;
    name: string | null;
    canPostVideos: boolean;
  };
  openReports: number;
  reporters: number;
  reasons: Record<string, number>;
  reports: {
    id: string;
    reason: string;
    note: string | null;
    status: string;
    reporter: {
      id: string;
      name: string | null;
    };
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-admin-moderation-reel-requests-id-remove"></a>
##### `POST /admin/moderation/reel-requests/{id}/remove`

**Remove a request; its open reports are settled and the owner told**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `204`** — no content.

---

<a id="get-admin-moderation"></a>
##### `GET /admin/moderation`

**Reports grouped by shop: most reporters first**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `view` | `"open" \| "handled"` | no | default "open" |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  groups: {
    shop: {
      id: string;
      name: string;
      slug: string;
      status: "setting_up" | "going_live" | "live" | "paused" | "suspended";
      statusReason: string | null;
    };
    openReports: number;
    reporters: number;
    reasons: {
      reason: "fake_shop" | "wrong_location" | "offer_not_honoured" | "banned_items" | "offensive" | "duplicate" | "spam" | "misleading" | "wrong_place_or_date" | "not_my_video" | "copyright" | "unsafe_work" | "other";
      count: number;
    }[];
    lastReportAt: string;  // ISO date-time
    reports: {
      id: string;
      targetType: "shop" | "offer" | "coupon" | "item" | "event" | "video" | "reel_request";
      targetId: string;
      targetTitle: string | null;
      reason: "fake_shop" | "wrong_location" | "offer_not_honoured" | "banned_items" | "offensive" | "duplicate" | "spam" | "misleading" | "wrong_place_or_date" | "not_my_video" | "copyright" | "unsafe_work" | "other";
      note: string | null;
      photo: Media | null;
      status: "open" | "dismissed" | "actioned";
      resolutionNote: string | null;
      reporter: {
        id: string;
        name: string | null;
        canReport: boolean;
      };
      createdAt: string;  // ISO date-time
      handledAt: string | null;  // ISO date-time
    }[];
  }[];
}
```

---

<a id="post-admin-moderation-shops-shopid-resolve"></a>
##### `POST /admin/moderation/shops/{shopId}/resolve`

**Dismiss, warn, remove content, pause, suspend or restore**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

Settles the shop’s open reports (or `reportIds`). The note goes to the owner; reporters are told the outcome. Support: remove_content only, as an approval request.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `shopId` | `string` | yes |  |

**Request body**

```ts
{
  action: "dismiss" | "warn" | "remove_content" | "pause" | "suspend" | "restore";
  note: string;  // 3–500 chars
  reportIds?: string[];  // 1–100 items; each: uuid
  content?: {
    type: "offer" | "coupon" | "item";
    id: string;  // uuid
  };
}
```

**Response `201`**

```ts
{
  status: "done" | "requested";
  approvalId: string | null;
  reportsResolved: number;
  shopStatus: "setting_up" | "going_live" | "live" | "paused" | "suspended";
}
```

---

<a id="get-admin-moderation-events"></a>
##### `GET /admin/moderation/events`

**Reported events: most reports first (view=handled: recently resolved)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `view` | `"open" \| "handled"` | no | default "open" |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  events: {
    event: {
      id: string;
      title: string;
      placeName: string;
      startsAt: string;  // ISO date-time
      endsAt: string;  // ISO date-time
      state: "draft" | "live" | "paused" | "ended" | "removed";
      statusReason: string | null;
      images: Media[];
      likeCount: number;
      poster: {
        id: string;
        name: string | null;
        canPostEvents: boolean;
      };
    };
    openReports: number;
    reporters: number;
    reasons: {
      reason: "fake_shop" | "wrong_location" | "offer_not_honoured" | "banned_items" | "offensive" | "duplicate" | "spam" | "misleading" | "wrong_place_or_date" | "not_my_video" | "copyright" | "unsafe_work" | "other";
      count: number;
    }[];
    lastReportAt: string;  // ISO date-time
    reports: {
      id: string;
      targetType: "shop" | "offer" | "coupon" | "item" | "event" | "video" | "reel_request";
      targetId: string;
      targetTitle: string | null;
      reason: "fake_shop" | "wrong_location" | "offer_not_honoured" | "banned_items" | "offensive" | "duplicate" | "spam" | "misleading" | "wrong_place_or_date" | "not_my_video" | "copyright" | "unsafe_work" | "other";
      note: string | null;
      photo: Media | null;
      status: "open" | "dismissed" | "actioned";
      resolutionNote: string | null;
      reporter: {
        id: string;
        name: string | null;
        canReport: boolean;
      };
      createdAt: string;  // ISO date-time
      handledAt: string | null;  // ISO date-time
    }[];
  }[];
}
```

---

<a id="post-admin-moderation-events-eventid-resolve"></a>
##### `POST /admin/moderation/events/{eventId}/resolve`

**Dismiss, pause, restore or remove an event**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

Settles the event’s open reports (or `reportIds`); works without reports too. The note goes to the poster; reporters are told the outcome. blockPoster (with pause or remove) stops the poster posting events. No refund. Support: pause or remove only, as an approval request.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `eventId` | `string` | yes |  |

**Request body**

```ts
{
  action: "dismiss" | "pause" | "restore" | "remove";
  note: string;  // 3–500 chars
  reportIds?: string[];  // 1–100 items; each: uuid
  blockPoster?: boolean;  // default false
}
```

**Response `201`**

```ts
{
  status: "done" | "requested";
  approvalId: string | null;
  reportsResolved: number;
  eventState: "draft" | "live" | "paused" | "ended" | "removed";
}
```

**Documented errors**

- **403** — FORBIDDEN: support asked for dismiss or restore
- **409** — EVENT_STATE_INVALID: e.g. restoring an event that is not paused

---

#### Tag: admin / approvals

<a id="get-admin-approvals"></a>
##### `GET /admin/approvals`

**Pending (oldest first), approved or rejected requests**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"pending" \| "approved" \| "rejected"` | no | default "pending" |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  approvals: {
    id: string;
    type: "refund" | "remove_content" | "extend_subscription" | "cancel_subscription";
    status: "pending" | "approved" | "rejected";
    targetType: string;
    targetId: string;
    payload: unknown;
    reason: string;
    requestedBy: {
      id: string;
      name: string | null;
      role: string;
    };
    decidedBy: {
      id: string;
      name: string | null;
    } | null;
    decisionNote: string | null;
    decidedAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-admin-approvals-id-approve"></a>
##### `POST /admin/approvals/{id}/approve`

**Approve: runs the refund, extension, cancellation or removal**

🛡️ **Admin panel** — roles: `super_admin`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  note?: string | null;  // max 300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  type: "refund" | "remove_content" | "extend_subscription" | "cancel_subscription";
  status: "pending" | "approved" | "rejected";
  targetType: string;
  targetId: string;
  payload: unknown;
  reason: string;
  requestedBy: {
    id: string;
    name: string | null;
    role: string;
  };
  decidedBy: {
    id: string;
    name: string | null;
  } | null;
  decisionNote: string | null;
  decidedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — APPROVAL_DECIDED, or SUBSCRIPTION_CHANGED (the request was closed instead)

---

<a id="post-admin-approvals-id-reject"></a>
##### `POST /admin/approvals/{id}/reject`

**Reject the request**

🛡️ **Admin panel** — roles: `super_admin`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  note?: string | null;  // max 300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  type: "refund" | "remove_content" | "extend_subscription" | "cancel_subscription";
  status: "pending" | "approved" | "rejected";
  targetType: string;
  targetId: string;
  payload: unknown;
  reason: string;
  requestedBy: {
    id: string;
    name: string | null;
    role: string;
  };
  decidedBy: {
    id: string;
    name: string | null;
  } | null;
  decisionNote: string | null;
  decidedAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
}
```

---

#### Tag: admin / billing

<a id="get-admin-plans"></a>
##### `GET /admin/plans`

**Plans with prices, limits and flags, and the platform settings**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Response `200`**

```ts
{
  plans: {
    code: "free" | "starter" | "basic" | "premium";
    name: string;
    id: string;
    sortOrder: number;
    updatedAt: string;  // ISO date-time
  }[];
  packages: {
    maxOffers: number;
    maxCoupons: number;
    maxBanners: number;
    maxStaff: number;
    maxShopVideos: number;
    priorityRanking: boolean;
    notifyFollowers: boolean;
    allInsights: boolean;
    code: string;
    name: string;
    planCode: "free" | "starter" | "basic" | "premium";
    includesAppointments: boolean;
    includesDelivery: boolean;
    priceMonthly: number;
    priceWithGst: number;
    buyable: boolean;
    whatsappCreditsMonthly: number;
    id: string;
    isActive: boolean;
    sortOrder: number;
    razorpayPlanId: string | null;
    updatedAt: string;  // ISO date-time
  }[];
  settings: {
    graceDays: number;
    followerNotifyDailyCap: number;
    feedDistanceKm: number;
    feedFreshnessDays: number;
    feedPremiumBoost: number;
    eventPrice: number;
    eventMaxDays: number;
    creatorsEnabled: boolean;
    creatorCodesEnabled: boolean;
    reelRequestsEnabled: boolean;
    creatorMinSubscribers: number;
    creatorReapplyDays: number;
    coinsPerSignup: number;
    coinValuePaise: number;
    codeSignupWindowDays: number;
    pointsWindowDays: number;
    reelDistanceKm: number;
    reelFreshnessDays: number;
    reelsPerCreatorPerPage: number;
    reelRequestMaxOpen: number;
    reelRequestMaxDays: number;
    screenshotRetentionDays: number;
    placeMinShops: number;
    bannerReachKm: number;
    maxItemsPerShop: number;
  };
}
```

---

<a id="patch-admin-plans-code"></a>
##### `PATCH /admin/plans/{code}`

**Change a plan (super admin)**

🛡️ **Admin panel** — roles: `super_admin`.

Lowering a limit never deletes anything. A new price applies to new subscriptions (a new Razorpay plan is made). Free stays at ₹0 with no offers, coupons or banners.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `code` | `string` | yes |  |

**Request body**

```ts
{
  name?: string;  // 1–40 chars
}
```

**Response `200`**

```ts
{
  code: "free" | "starter" | "basic" | "premium";
  name: string;
  id: string;
  sortOrder: number;
  updatedAt: string;  // ISO date-time
}
```

---

<a id="patch-admin-packages-code"></a>
##### `PATCH /admin/packages/{code}`

**Change a package: name, monthly price excl. GST, on sale, order (super admin)**

🛡️ **Admin panel** — roles: `super_admin`.

A new price applies to new subscriptions (a new Razorpay plan is made). Free stays at ₹0 and on sale. A package with price 0 can’t be bought.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `code` | `string` | yes |  |

**Request body**

```ts
{
  name?: string;  // 1–60 chars
  priceMonthly?: number;  // int; 0–100000000
  maxOffers?: number;  // int; 0–10000
  maxCoupons?: number;  // int; 0–10000
  maxBanners?: number;  // int; 0–10000
  maxStaff?: number;  // int; 0–20
  maxShopVideos?: number;  // int; 0–10000
  whatsappCreditsMonthly?: number;  // int; 0–100000
  priorityRanking?: boolean;
  notifyFollowers?: boolean;
  allInsights?: boolean;
  isActive?: boolean;
  sortOrder?: number;  // int; 0–100
}
```

**Response `200`**

```ts
{
  maxOffers: number;
  maxCoupons: number;
  maxBanners: number;
  maxStaff: number;
  maxShopVideos: number;
  priorityRanking: boolean;
  notifyFollowers: boolean;
  allInsights: boolean;
  code: string;
  name: string;
  planCode: "free" | "starter" | "basic" | "premium";
  includesAppointments: boolean;
  includesDelivery: boolean;
  priceMonthly: number;
  priceWithGst: number;
  buyable: boolean;
  whatsappCreditsMonthly: number;
  id: string;
  isActive: boolean;
  sortOrder: number;
  razorpayPlanId: string | null;
  updatedAt: string;  // ISO date-time
}
```

---

<a id="get-admin-settings"></a>
##### `GET /admin/settings`

**Delivery add-on and banner slot prices, grace days, notification cap**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Response `200`**

```ts
{
  graceDays: number;
  followerNotifyDailyCap: number;
  feedDistanceKm: number;
  feedFreshnessDays: number;
  feedPremiumBoost: number;
  eventPrice: number;
  eventMaxDays: number;
  creatorsEnabled: boolean;
  creatorCodesEnabled: boolean;
  reelRequestsEnabled: boolean;
  creatorMinSubscribers: number;
  creatorReapplyDays: number;
  coinsPerSignup: number;
  coinValuePaise: number;
  codeSignupWindowDays: number;
  pointsWindowDays: number;
  reelDistanceKm: number;
  reelFreshnessDays: number;
  reelsPerCreatorPerPage: number;
  reelRequestMaxOpen: number;
  reelRequestMaxDays: number;
  screenshotRetentionDays: number;
  placeMinShops: number;
  bannerReachKm: number;
  maxItemsPerShop: number;
}
```

---

<a id="patch-admin-settings"></a>
##### `PATCH /admin/settings`

**Change platform settings (super admin)**

🛡️ **Admin panel** — roles: `super_admin`.

**Request body**

```ts
{
  graceDays?: number;  // int; 0–30
  followerNotifyDailyCap?: number;  // int; 1–50
  feedDistanceKm?: number;  // 0.5–30
  feedFreshnessDays?: number;  // 0.5–90
  feedPremiumBoost?: number;  // 1–5
  eventPrice?: number;  // int; 0–100000000
  eventMaxDays?: number;  // int; 1–90
  creatorsEnabled?: boolean;
  creatorCodesEnabled?: boolean;
  reelRequestsEnabled?: boolean;
  creatorMinSubscribers?: number;  // int; 0–10000000
  creatorReapplyDays?: number;  // int; 0–365
  coinsPerSignup?: number;  // int; 0–10000
  coinValuePaise?: number;  // int; 0–10000
  codeSignupWindowDays?: number;  // int; 0–90
  pointsWindowDays?: number;  // int; 1–365
  reelDistanceKm?: number;  // 0.5–30
  reelFreshnessDays?: number;  // 0.5–90
  reelsPerCreatorPerPage?: number;  // int; 1–20
  reelRequestMaxOpen?: number;  // int; 1–20
  reelRequestMaxDays?: number;  // int; 1–90
  screenshotRetentionDays?: number;  // int; 1–365
  placeMinShops?: number;  // int; 1–1000
  bannerReachKm?: number;  // 1–30
  maxItemsPerShop?: number;  // int; 1–10000
}
```

**Response `200`**

```ts
{
  graceDays: number;
  followerNotifyDailyCap: number;
  feedDistanceKm: number;
  feedFreshnessDays: number;
  feedPremiumBoost: number;
  eventPrice: number;
  eventMaxDays: number;
  creatorsEnabled: boolean;
  creatorCodesEnabled: boolean;
  reelRequestsEnabled: boolean;
  creatorMinSubscribers: number;
  creatorReapplyDays: number;
  coinsPerSignup: number;
  coinValuePaise: number;
  codeSignupWindowDays: number;
  pointsWindowDays: number;
  reelDistanceKm: number;
  reelFreshnessDays: number;
  reelsPerCreatorPerPage: number;
  reelRequestMaxOpen: number;
  reelRequestMaxDays: number;
  screenshotRetentionDays: number;
  placeMinShops: number;
  bannerReachKm: number;
  maxItemsPerShop: number;
}
```

---

<a id="get-admin-subscriptions"></a>
##### `GET /admin/subscriptions`

**Subscriptions (A-06)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

view=expiring: ends or renews in 7 days; view=payment_failed: renewal failed (past due).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `view` | `"all" \| "expiring" \| "payment_failed"` | no | default "all" |
| `status` | `"pending" \| "active" \| "past_due" \| "cancelled" \| "expired"` | no |  |
| `kind` | `"plan"` | no |  |
| `shopId` | `string` | no | uuid |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  subscriptions: {
    id: string;
    kind: "plan";
    planCode: "free" | "starter" | "basic" | "premium" | null;
    packageCode: string | null;
    packageName: string | null;
    status: "pending" | "active" | "past_due" | "cancelled" | "expired";
    amount: number;
    currentPeriodStart: string | null;  // ISO date-time
    currentPeriodEnd: string | null;  // ISO date-time
    graceUntil: string | null;  // ISO date-time
    cancelAtPeriodEnd: boolean;
    manual: boolean;
    startsAt: string | null;  // ISO date-time
    shop: {
      id: string;
      name: string;
      slug: string;
    };
    razorpaySubscriptionId: string | null;
    remoteCancelPending: boolean;
    activatedAt: string | null;  // ISO date-time
    cancelledAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
  }[];
  nextCursor: string | null;
}
```

---

<a id="post-admin-subscriptions-grant"></a>
##### `POST /admin/subscriptions/grant`

**Give a package for N days without Razorpay (super admin)**

🛡️ **Admin panel** — roles: `super_admin`.

For shops while Razorpay KYC is pending, or as goodwill. No auto-renewal.

**Request body**

```ts
{
  shopId: string;  // uuid
  package: string;  // pattern `^[a-z][a-z0-9_]{1,39}$`
  days: number;  // int; 1–366
  reason: string;  // 3–300 chars
}
```

**Response `201`**

```ts
{
  id: string;
  kind: "plan";
  planCode: "free" | "starter" | "basic" | "premium" | null;
  packageCode: string | null;
  packageName: string | null;
  status: "pending" | "active" | "past_due" | "cancelled" | "expired";
  amount: number;
  currentPeriodStart: string | null;  // ISO date-time
  currentPeriodEnd: string | null;  // ISO date-time
  graceUntil: string | null;  // ISO date-time
  cancelAtPeriodEnd: boolean;
  manual: boolean;
  startsAt: string | null;  // ISO date-time
  shop: {
    id: string;
    name: string;
    slug: string;
  };
  razorpaySubscriptionId: string | null;
  remoteCancelPending: boolean;
  activatedAt: string | null;  // ISO date-time
  cancelledAt: string | null;  // ISO date-time
  createdAt: string;  // ISO date-time
}
```

---

<a id="post-admin-subscriptions-id-extend"></a>
##### `POST /admin/subscriptions/{id}/extend`

**Extend by N days (super admin; admin/manager: approval request)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  days: number;  // int; 1–90
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  status: "done" | "requested";
  approvalId: string | null;
}
```

---

<a id="post-admin-subscriptions-id-cancel"></a>
##### `POST /admin/subscriptions/{id}/cancel`

**Cancel now or at period end (super admin; admin/manager: approval request)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  atPeriodEnd?: boolean;  // default false
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  status: "done" | "requested";
  approvalId: string | null;
}
```

---

<a id="get-admin-payments"></a>
##### `GET /admin/payments`

**Every payment (A-07): shop, purpose, amount, GST, method, status**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"created" \| "paid" \| "failed" \| "refunded" \| "partially_refunded"` | no |  |
| `purpose` | `"subscription" \| "banner" \| "event" \| "whatsapp_recharge"` | no |  |
| `shopId` | `string` | no | uuid |
| `from` | `string` | no | ISO date-time |
| `to` | `string` | no | ISO date-time |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  payments: {
    id: string;
    purpose: "subscription" | "banner" | "event" | "whatsapp_recharge";
    description: string;
    status: "created" | "paid" | "failed" | "refunded" | "partially_refunded";
    amount: number;
    gstAmount: number;
    refundedAmount: number;
    method: string | null;
    invoiceNumber: string | null;
    periodStart: string | null;  // ISO date-time
    periodEnd: string | null;  // ISO date-time
    failureReason: string | null;
    paidAt: string | null;  // ISO date-time
    createdAt: string;  // ISO date-time
    shop: {
      id: string;
      name: string;
      slug: string;
    } | null;
    payer: {
      id: string;
      name: string | null;
    } | null;
    eventId: string | null;
    subscriptionId: string | null;
    razorpayPaymentId: string | null;
    refundedAt: string | null;  // ISO date-time
  }[];
  nextCursor: string | null;
}
```

---

<a id="post-admin-payments-id-refund"></a>
##### `POST /admin/payments/{id}/refund`

**Refund all or part (super admin; admin/manager: approval request)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  amount?: number;  // int; ≥ 0
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  status: "done" | "requested";
  approvalId: string | null;
}
```

---

<a id="get-admin-revenue"></a>
##### `GET /admin/revenue`

**Revenue by day, month, plan, district or state (A-08); format=csv to export**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

Support can view but not export (PRD §3).

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `groupBy` | `"day" \| "month" \| "plan" \| "district" \| "state"` | no | default "day" |
| `from` | `string` | no | YYYY-MM-DD |
| `to` | `string` | no | YYYY-MM-DD |
| `format` | `"json" \| "csv"` | no | default "json" |

**Response `200`**

```ts
{
  groupBy: "day" | "month" | "plan" | "district" | "state";
  from: string;  // YYYY-MM-DD
  to: string;  // YYYY-MM-DD
  rows: {
    key: string;
    label: string;
    payments: number;
    gross: number;
    gst: number;
    refunded: number;
    net: number;
  }[];
  totals: {
    payments: number;
    gross: number;
    gst: number;
    refunded: number;
    net: number;
  };
}
```

---

#### Tag: admin / whatsapp

<a id="get-admin-whatsapp-packs"></a>
##### `GET /admin/whatsapp/packs`

**Credit packs, on sale or not**

🛡️ **Admin panel** — roles: `super_admin`, `admin`.

**Response `200`**

```ts
{
  packs: {
    code: string;
    name: string;
    credits: number;
    price: number;
    priceWithGst: number;
    buyable: boolean;
    id: string;
    isActive: boolean;
    sortOrder: number;
    updatedAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-admin-whatsapp-packs"></a>
##### `POST /admin/whatsapp/packs`

**Add a credit pack (super admin). Price 0 = not on sale**

🛡️ **Admin panel** — roles: `super_admin`.

**Request body**

```ts
{
  code: string;  // pattern `^[a-z][a-z0-9_]{1,39}$`
  name: string;  // 1–60 chars
  credits: number;  // int; 1–1000000
  price: number;  // int; 0–100000000
  isActive?: boolean;  // default true
  sortOrder?: number;  // int; 0–100; default 0
}
```

**Response `201`**

```ts
{
  code: string;
  name: string;
  credits: number;
  price: number;
  priceWithGst: number;
  buyable: boolean;
  id: string;
  isActive: boolean;
  sortOrder: number;
  updatedAt: string;  // ISO date-time
}
```

**Documented errors**

- **409** — WHATSAPP_PACK_EXISTS

---

<a id="patch-admin-whatsapp-packs-code"></a>
##### `PATCH /admin/whatsapp/packs/{code}`

**Change a credit pack (super admin)**

🛡️ **Admin panel** — roles: `super_admin`.

Applies to new checkouts; credits already bought never change.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `code` | `string` | yes |  |

**Request body**

```ts
{
  name?: string;  // 1–60 chars
  credits?: number;  // int; 1–1000000
  price?: number;  // int; 0–100000000
  isActive?: boolean;
  sortOrder?: number;  // int; 0–100
}
```

**Response `200`**

```ts
{
  code: string;
  name: string;
  credits: number;
  price: number;
  priceWithGst: number;
  buyable: boolean;
  id: string;
  isActive: boolean;
  sortOrder: number;
  updatedAt: string;  // ISO date-time
}
```

---

<a id="get-admin-shops-id-whatsapp"></a>
##### `GET /admin/shops/{id}/whatsapp`

**A shop's WhatsApp alerts, credits and the last 50 changes**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  enabled: boolean;
  alertNumber: string | null;
  verifiedAt: string | null;  // ISO date-time
  credits: {
    planAllowance: number;
    planUsed: number;
    planLeft: number;
    paid: number;
    total: number;
    month: string;
  };
  history: {
    id: string;
    kind: "recharge" | "message" | "refund" | "adjustment";
    source: "plan" | "paid";
    credits: number;
    paidBalanceAfter: number;
    orderId: string | null;
    orderNumber: string | null;
    paymentId: string | null;
    note: string | null;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-admin-shops-id-whatsapp-adjust"></a>
##### `POST /admin/shops/{id}/whatsapp/adjust`

**Add (+) or take (−) bought credits with a reason (super admin)**

🛡️ **Admin panel** — roles: `super_admin`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  credits: number;  // int; -100000–100000
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  enabled: boolean;
  alertNumber: string | null;
  verifiedAt: string | null;  // ISO date-time
  credits: {
    planAllowance: number;
    planUsed: number;
    planLeft: number;
    paid: number;
    total: number;
    month: string;
  };
  history: {
    id: string;
    kind: "recharge" | "message" | "refund" | "adjustment";
    source: "plan" | "paid";
    credits: number;
    paidBalanceAfter: number;
    orderId: string | null;
    orderNumber: string | null;
    paymentId: string | null;
    note: string | null;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

#### Tag: admin / creators

<a id="get-admin-creator-codes-id-signups"></a>
##### `GET /admin/creator-codes/{id}/signups`

**Sign-ups with a code: time, account, how it signed up, network**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"waiting_for_phone" \| "credited" \| "refused" \| "voided"` | no |  |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–200; default 100 |

**Response `200`**

```ts
{
  items: {
    id: string;
    user: {
      id: string;
      name: string | null;
    } | null;
    signedUpWith: "phone" | "email" | "google" | null;
    ip: string | null;
    status: "waiting_for_phone" | "credited" | "refused" | "voided";
    coins: number;
    createdAt: string;  // ISO date-time
    creditedAt: string | null;  // ISO date-time
    voidReason: string | null;
  }[];
  nextCursor: string | null;
}
```

---

<a id="post-admin-creator-codes-id-signups-void"></a>
##### `POST /admin/creator-codes/{id}/signups/void`

**Void chosen sign-ups or a period: coins taken back, accounts told**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  ids?: string[];  // 1–500 items; each: uuid
  from?: string;  // ISO date-time
  to?: string;  // ISO date-time
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  voided: number;
  coinsTakenBack: number;
}
```

---

<a id="get-admin-coins"></a>
##### `GET /admin/coins`

**Coins users hold and what they are worth**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Response `200`**

```ts
{
  coins: number;
  valuePaise: number;
  holders: number;
}
```

---

<a id="get-admin-creators-applications"></a>
##### `GET /admin/creators/applications`

**Applications by status, oldest first**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"pending" \| "approved" \| "rejected" \| "withdrawn"` | no | default "pending" |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  items: {
    id: string;
    channelHandle: string;
    channelUrl: string;
    subscribers: number;
    home: PlaceRef | null;
    categories: {
      id: string;
      name: string;
    }[];
    bio: string;
    status: "pending" | "approved" | "rejected" | "withdrawn";
    rejectReason: string | null;
    createdAt: string;  // ISO date-time
    reviewedAt: string | null;  // ISO date-time
    user: {
      id: string;
      name: string | null;
      phone: string | null;
    };
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-admin-creators-applications-id"></a>
##### `GET /admin/creators/applications/{id}`

**An application with 5-minute screenshot links and the proposed code**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  channelHandle: string;
  channelUrl: string;
  subscribers: number;
  home: PlaceRef | null;
  categories: {
    id: string;
    name: string;
  }[];
  bio: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  rejectReason: string | null;
  createdAt: string;  // ISO date-time
  reviewedAt: string | null;  // ISO date-time
  user: {
    id: string;
    name: string | null;
    phone: string | null;
  };
  screenshots: string[];
  proposedNamePart: string;
  minSubscribers: number;
}
```

---

<a id="post-admin-creators-applications-id-approve"></a>
##### `POST /admin/creators/applications/{id}/approve`

**Approve: the creator gets their code; `namePart` overrides its name**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  namePart?: string;  // pattern `^[A-Z]{3,8}$`
}
```

**Response `200`**

```ts
{
  id: string;
  channelHandle: string;
  channelUrl: string;
  subscribers: number;
  home: PlaceRef | null;
  categories: {
    id: string;
    name: string;
  }[];
  bio: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  rejectReason: string | null;
  createdAt: string;  // ISO date-time
  reviewedAt: string | null;  // ISO date-time
  user: {
    id: string;
    name: string | null;
    phone: string | null;
  };
  screenshots: string[];
  proposedNamePart: string;
  minSubscribers: number;
}
```

---

<a id="post-admin-creators-applications-id-reject"></a>
##### `POST /admin/creators/applications/{id}/reject`

**Reject with a reason the applicant sees**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  channelHandle: string;
  channelUrl: string;
  subscribers: number;
  home: PlaceRef | null;
  categories: {
    id: string;
    name: string;
  }[];
  bio: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  rejectReason: string | null;
  createdAt: string;  // ISO date-time
  reviewedAt: string | null;  // ISO date-time
  user: {
    id: string;
    name: string | null;
    phone: string | null;
  };
  screenshots: string[];
  proposedNamePart: string;
  minSubscribers: number;
}
```

---

<a id="get-admin-creators"></a>
##### `GET /admin/creators`

**Creators with code, points, sign-ups (7 and 30 days) and live reels**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"active" \| "revoked" \| "blocked"` | no |  |
| `district` | `string` | no | 2–60 chars |
| `q` | `string` | no | 2–60 chars |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  items: {
    id: string;
    name: string | null;
    channelHandle: string | null;
    channelUrl: string | null;
    home: PlaceRef | null;
    status: "active" | "revoked" | "blocked" | "deleted";
    approvedAt: string;  // ISO date-time
    code: {
      id: string;
      code: string;
      status: "active" | "off" | "replaced";
    } | null;
    points: number;
    signups7Days: number;
    signups30Days: number;
    liveReels: number;
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-admin-creators-id"></a>
##### `GET /admin/creators/{id}`

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  channelHandle: string | null;
  channelUrl: string | null;
  home: PlaceRef | null;
  status: "active" | "revoked" | "blocked" | "deleted";
  approvedAt: string;  // ISO date-time
  code: {
    id: string;
    code: string;
    status: "active" | "off" | "replaced";
  } | null;
  points: number;
  signups7Days: number;
  signups30Days: number;
  liveReels: number;
}
```

---

<a id="post-admin-creators-id-action"></a>
##### `POST /admin/creators/{id}/{action}`

**revoke (code stops, reels leave the feed), block (also no re-applying) or restore**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |
| `action` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  channelHandle: string | null;
  channelUrl: string | null;
  home: PlaceRef | null;
  status: "active" | "revoked" | "blocked" | "deleted";
  approvedAt: string;  // ISO date-time
  code: {
    id: string;
    code: string;
    status: "active" | "off" | "replaced";
  } | null;
  points: number;
  signups7Days: number;
  signups30Days: number;
  liveReels: number;
}
```

---

<a id="post-admin-creators-id-code-action"></a>
##### `POST /admin/creators/{id}/code/{action}`

**Code off, on, or replace with a new number (the old one stops at once)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |
| `action` | `string` | yes |  |

**Request body**

```ts
{
  reason: string;  // 3–300 chars
}
```

**Response `200`**

```ts
{
  id: string;
  name: string | null;
  channelHandle: string | null;
  channelUrl: string | null;
  home: PlaceRef | null;
  status: "active" | "revoked" | "blocked" | "deleted";
  approvedAt: string;  // ISO date-time
  code: {
    id: string;
    code: string;
    status: "active" | "off" | "replaced";
  } | null;
  points: number;
  signups7Days: number;
  signups30Days: number;
  liveReels: number;
}
```

---

#### Tag: admin / tickets

<a id="get-admin-tickets"></a>
##### `GET /admin/tickets`

**Tickets by status and assignee (me, unassigned or an admin id)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Query parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `status` | `"open" \| "in_progress" \| "resolved"` | no |  |
| `assigned` | `"me" \| "unassigned" \| string` | no |  |
| `cursor` | `string` | no | uuid |
| `limit` | `number` | no | int; 1–100; default 50 |

**Response `200`**

```ts
{
  tickets: {
    id: string;
    number: number;
    subject: string;
    status: "open" | "in_progress" | "resolved";
    shop: {
      id: string;
      name: string;
    } | null;
    createdAt: string;  // ISO date-time
    updatedAt: string;  // ISO date-time
    createdBy: {
      id: string;
      name: string | null;
      role: string;
    };
    assignedTo: {
      id: string;
      name: string | null;
    } | null;
  }[];
  nextCursor: string | null;
}
```

---

<a id="get-admin-tickets-id"></a>
##### `GET /admin/tickets/{id}`

**A ticket with every message, internal notes included**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Response `200`**

```ts
{
  id: string;
  number: number;
  subject: string;
  status: "open" | "in_progress" | "resolved";
  shop: {
    id: string;
    name: string;
  } | null;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
  createdBy: {
    id: string;
    name: string | null;
    role: string;
  };
  assignedTo: {
    id: string;
    name: string | null;
  } | null;
  messages: {
    id: string;
    body: string;
    from: "customer" | "adsapp";
    authorName: string | null;
    internal: boolean;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="patch-admin-tickets-id"></a>
##### `PATCH /admin/tickets/{id}`

**Change status (open, in progress, resolved) or assignee**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  status?: "open" | "in_progress" | "resolved";
  assignedToId?: string | null;  // uuid
}
```

**Response `200`**

```ts
{
  id: string;
  number: number;
  subject: string;
  status: "open" | "in_progress" | "resolved";
  shop: {
    id: string;
    name: string;
  } | null;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
  createdBy: {
    id: string;
    name: string | null;
    role: string;
  };
  assignedTo: {
    id: string;
    name: string | null;
  } | null;
  messages: {
    id: string;
    body: string;
    from: "customer" | "adsapp";
    authorName: string | null;
    internal: boolean;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

<a id="post-admin-tickets-id-messages"></a>
##### `POST /admin/tickets/{id}/messages`

**Reply to the customer, or add an internal note (internal: true)**

🛡️ **Admin panel** — roles: `super_admin`, `admin`, `manager`, `support`.

**Path parameters**

| Name | Type | Required | Notes |
|---|---|---|---|
| `id` | `string` | yes |  |

**Request body**

```ts
{
  body: string;  // 1–2000 chars
  internal?: boolean;  // default false
}
```

**Response `201`**

```ts
{
  id: string;
  number: number;
  subject: string;
  status: "open" | "in_progress" | "resolved";
  shop: {
    id: string;
    name: string;
  } | null;
  createdAt: string;  // ISO date-time
  updatedAt: string;  // ISO date-time
  createdBy: {
    id: string;
    name: string | null;
    role: string;
  };
  assignedTo: {
    id: string;
    name: string | null;
  } | null;
  messages: {
    id: string;
    body: string;
    from: "customer" | "adsapp";
    authorName: string | null;
    internal: boolean;
    createdAt: string;  // ISO date-time
  }[];
}
```

---

## Appendix A. Common types

These shapes repeat across many responses, so the reference uses their names.

### `Media`

```ts
type Media = {
  key: string;
  url: string;
  sizes: {
    sm: string;
    md: string;
    lg: string;
  };
};
```

### `LatLng`

```ts
type LatLng = {
  lat: number;  // -90–90
  lng: number;  // -180–180
};
```

### `TimeRange`

```ts
type TimeRange = {
  open: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
  close: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
};
```

### `PlaceRef`

```ts
type PlaceRef = {
  pincode: string;
  name: string;
  district: string;
  state: string;
};
```

### `ShopTimings`

```ts
type ShopTimings = {
  mon: TimeRange[];  // max 3 items
  tue: TimeRange[];  // max 3 items
  wed: TimeRange[];  // max 3 items
  thu: TimeRange[];  // max 3 items
  fri: TimeRange[];  // max 3 items
  sat: TimeRange[];  // max 3 items
  sun: TimeRange[];  // max 3 items
  holidays?: Array<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun">;  // max 7 items; default []
};
```

### `InsightMetric`

```ts
type InsightMetric = {
  total: number;  // int
  previousTotal: number;  // int
  changePercent: number | null;
  series: DailyPoint[];
};
```

### `SessionTimes`

```ts
type SessionTimes = {
  start: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
  end: string;  // pattern `^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$`
  minutes: number;  // int; 2–240
};
```

### `CategoryRef`

```ts
type CategoryRef = {
  id: string;
  slug: string;
  name: string;
};
```

### `Usage`

```ts
type Usage = {
  used: number;  // int
  limit: number;  // int
};
```

## Appendix B. Error codes

Every error body is `{ code, message, details? }`. Switch on `code`, never on `message`. "Status" is the HTTP status the API uses for that code (from the source).


**Generic**

| Code | Status | Meaning / `details` |
|---|---|---|
| `BAD_REQUEST` | 400 | Malformed request (bad JSON, a path id that is not a UUID, …). |
| `VALIDATION_FAILED` | 400 | Some fields are invalid. details: { issues: [{ path, message }] } — show each `message` under the field named by `path` (dot path, e.g. `timings.mon.0.open`). Services use the same shape (e.g. `pincode` "Unknown PIN code"). |
| `UNAUTHORIZED` | 401 | No access token, or an invalid one: open the login screen (or the login sheet). |
| `FORBIDDEN` | 403 | Logged in but not allowed: wrong role, staff without the permission, liking your own post, … |
| `NOT_FOUND` | 404 | Does not exist, or is not visible to this caller (e.g. an ended offer). |
| `CONFLICT` | 409 | Generic conflict. |
| `RATE_LIMITED` | 429 | details: { retryAfter: seconds } |
| `INTERNAL` | 500, 503 | Unexpected server error (500): show "Something went wrong, try again". 503 only when YouTube could not be reached. |

**Auth — tokens and sessions**

| Code | Status | Meaning / `details` |
|---|---|---|
| `TOKEN_EXPIRED` | 401 | Access token expired: call POST /auth/refresh (or /auth/admin/refresh) and retry once. |
| `SESSION_EXPIRED` | 401 | Refresh cookie missing, expired or revoked: show the login screen. |
| `ACCOUNT_BLOCKED` | 403, 409 | The account was disabled by an admin: log out and show a message. |

**Auth — OTP**

| Code | Status | Meaning / `details` |
|---|---|---|
| `OTP_EXPIRED` | 400 | No active code for this phone/email (expired, used, or never sent). |
| `OTP_INVALID` | 400 | details: { attemptsLeft } |
| `OTP_TOO_MANY_ATTEMPTS` | 400 | Too many wrong codes; the code is discarded and a new one must be requested. |
| `OTP_LOCKED` | 429 | Too many wrong codes for this phone/email (10 within 1 hour): nothing is sent or checked until the hour ends. details: { retryAfter } (seconds). Suggest the other channel (email/phone). |

**Auth — Google sign-in**

| Code | Status | Meaning / `details` |
|---|---|---|
| `GOOGLE_UNAVAILABLE` | 503 | Google sign-in is not configured on this server (GOOGLE_CLIENT_IDS unset). |
| `GOOGLE_TOKEN_INVALID` | 401 | The Google ID token is invalid, expired or for another app: sign in with Google again. |

**Auth — owner sign-up (S-01)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `ALREADY_REGISTERED` | 409 | Phone or email already belongs to a shop owner or admin: show "Log in instead". |
| `EMAIL_IN_USE` | 409 | Email (or Google account) is linked to a different Adsapp account. |
| `SIGNUP_EXPIRED` | 400 | The sign-up token expired or is invalid: restart from the phone step. |
| `OTP_LOGIN_REQUIRED` | 403 | A shop owner or staff account tried "Continue with Google": log in with phone or email OTP. |

**Shop dashboard access**

| Code | Status | Meaning / `details` |
|---|---|---|
| `SHOP_NOT_SET_UP` | 404 | An owner without a shop yet called a shop route: open the shop wizard. |
| `STAFF_DISABLED` | 403 | The staff login is paused because the shop's plan has no staff logins (S-18). |

**Shops (S-02, S-03)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `SHOP_ALREADY_EXISTS` | 409 | The owner already has a shop (one shop per owner in the MVP). |
| `OUTSIDE_SERVICE_AREA` | 422 | The point is outside India. Shops, events and videos can be anywhere in India (there are no service areas). |
| `SHOP_INCOMPLETE` | 422 | details: { missing: string[] } — wizard fields still needed before publishing. |
| `SHOP_ALREADY_PUBLISHED` | 409 | Publish was called on a shop that is not in `setting_up`. details: { status } |
| `SHOP_SUSPENDED` | 403 | The shop is suspended: only support can restore it. |
| `CATEGORY_INVALID` | 422 | The category does not exist or is inactive. |
| `MEDIA_INVALID` | 422 | An uploaded file key does not belong to this shop or this field, the file is missing, or it is not a usable image. details: { field?, reason? } with reason missing \| not_image \| too_small \| too_large. |
| `MEDIA_NOT_READY` | 503 | The photo couldn't be prepared in time (the image worker is busy or down): try again. |

**Plans (rule 4)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `PLAN_LIMIT_REACHED` | 403 | The package limit is reached: details { resource, limit, plan, package } — show the upgrade prompt. resource: offer \| coupon \| banner \| shop_video |

**Catalogue: items, offers, coupons (S-06 – S-09, S-13, U-14)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `ITEMS_NEED_ORDERS` | 403 | Store items are only for shops that take orders (home delivery, with a package that includes Delivery): details { reason: 'addon' \| 'delivery_off' }. addon = choose a package with Delivery; delivery_off = switch delivery on. |
| `ITEMS_LIMIT_REACHED` | 409 | The shop has `maxItemsPerShop` items (admin setting): details { limit, count } (audit LIM-15). |
| `OFFER_LOCKED` | 409 | The offer or coupon can't change now: details { reason } (e.g. a coupon was claimed). |
| `OFFER_STATE_INVALID` | 409 | This status change isn't allowed (e.g. publishing an ended offer). details: { status } |
| `BANNER_STATE_INVALID` | 409 | This banner change isn't allowed now (e.g. editing a removed banner). details: { status } |
| `OFFER_IMAGE_REQUIRED` | 422 | An offer needs at least one photo (S-08): on create, on every edit and before publishing. |
| `EVENT_IMAGE_REQUIRED` | 422 | An event needs 1 to 3 photos (U-31). |
| `EVENT_LOCKED` | 409 | The event is paid for: its date, time and place can't change (U-32). details: { fields } |
| `EVENT_STATE_INVALID` | 409 | Not allowed in the event's state (e.g. paying for a live event, editing a removed one). details: { state } |
| `EVENT_DATES_INVALID` | 422 | The event's dates don't fit: it must end in the future and at most N days after posting. details: { maxDays } |
| `EVENT_POSTING_BLOCKED` | 403 | A manager stopped this account from posting events (A-11b). |
| `CONTENT_REMOVED` | 409 | A manager removed this coupon or item (A-11): the shop can't switch it on or show it again. |
| `COUPON_UNAVAILABLE` | 409 | The coupon can't be claimed now: offer not live, coupon off or expired, or shop not live. |
| `COUPON_SOLD_OUT` | 409 | Every coupon has been claimed. |
| `ALREADY_CLAIMED` | 409 | The user already has this coupon (one per user). |
| `OWN_SHOP_COUPON` | 403 | Shop owners and staff can't claim their own shop's coupons. |
| `ALREADY_REDEEMED` | 409 | Redeem: the code was already used. details: { redeemedAt } |
| `NOT_YOUR_COUPON` | 404 | Redeem: no such code at this shop. |
| `COUPON_EXPIRED` | 409 | Redeem: the coupon expired before it was used. |
| `DELIVERY_ADDON_REQUIRED` | 403 | Delivery settings need an active package that includes Delivery (older wording: "Delivery add-on"). details: { availableOnPlan } |

**Profile (U-18, U-20)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `PHONE_IN_USE` | 409 | The phone number belongs to another Adsapp account. |
| `LOCATION_LIMIT_REACHED` | 409 | Saved locations are full (10). |
| `ACCOUNT_DELETE_BLOCKED` | 409 | A shop owner can't delete the account while the shop exists: contact support. |
| `CONTACT_MISSING` | 400 | The account has no phone (or email) to send the code to. |

**Staff (S-18)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `STAFF_USERNAME_TAKEN` | 409 | The owner picked a username already used by another staff login of the shop. |
| `PASSWORD_CHANGE_REQUIRED` | 403 | Staff login with a temporary password: send it again with `newPassword` and `consent`. |

**Auth — admin (A-01) and staff (S-18) passwords**

| Code | Status | Meaning / `details` |
|---|---|---|
| `INVALID_CREDENTIALS` | 401 |  |
| `ACCOUNT_LOCKED` | 429 | details: { retryAfter: seconds } |
| `ADMIN_LOGIN_REQUIRED` | 403 | An admin account tried the end-user OTP login; use the admin panel. |

**Admin accounts (A-02)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `ROLE_NOT_ALLOWED` | 403 | The caller's role can't create or manage this role (only roles below their own). |
| `SETUP_LINK_INVALID` | 400 | The invite or password-reset link is expired, already used or replaced by a newer one. |

**Billing (S-04, A-06, A-07, A-09)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `PAYMENTS_UNAVAILABLE` | 503 | Online payment isn't set up yet (Razorpay): ask support to activate the plan. |
| `PAYMENT_INVALID` | 400 | The Razorpay payment signature didn't match: the payment can't be trusted. |
| `ALREADY_SUBSCRIBED` | 409 | The shop already has this package. details: { kind } |
| `PLAN_UNAVAILABLE` | 409 | The plan can't be bought now: Free, switched off, or no price set yet. |
| `ADDON_NEEDS_PLAN` | — | Legacy (the separate Delivery add-on is no longer sold). Should not appear. |
| `NO_SUBSCRIPTION` | 409 | Nothing to cancel, extend or refund. |
| `CHECKOUT_IN_PROGRESS` | 409 | A checkout for this shop is being opened right now (double click); try again in a moment. |
| `CHECKOUT_ALREADY_PAID` | 409 | The shop's earlier checkout was paid after all, so that package is now active; no new checkout was opened. details: { package } |
| `REFUND_INVALID` | 409 | Refund amount is more than what is left of the payment, or the payment isn't paid. |

**Orders (U-16, U-17, S-11, S-12)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `ORDERS_UNAVAILABLE` | — | The shop doesn't take delivery orders now. details { reason: 'addon' \| 'delivery_off' \| 'shop_not_live' }. |
| `NOT_DELIVERING_NOW` | — | Outside the shop's delivery hours (or the shop is closed). |
| `OUTSIDE_DELIVERY_AREA` | — | The address is farther than the shop delivers. details: { distanceM, radiusM } |
| `BELOW_MIN_ORDER` | — | details: { minOrderValue, subtotal } (paise) |
| `ORDER_TOO_LARGE` | — | The total is above ORDER_LIMITS.MAX_TOTAL. details: { maxTotal, total } (paise) |
| `ITEM_UNAVAILABLE` | — | Some items are hidden, out of stock or not from this shop. details: { itemIds } |
| `PRICE_CHANGED` | — | Prices changed since the cart was shown. details: { subtotal, deliveryFee, total } |
| `ADDRESS_INCOMPLETE` | — | The saved location needs an address line and area before delivery. details: { missing } |
| `PHONE_REQUIRED` | — | The account has no phone: send `contactPhone` so the shop can call. |
| `OWN_SHOP_ORDER` | — | Owners and staff can't order from their own shop. |
| `ORDER_STATE_INVALID` | 409 | That status change isn't allowed. details: { status, allowed } |

**Appointments (token system)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `APPOINTMENTS_UNAVAILABLE` | 403, 409 | The shop isn't taking bookings. details: { reason: 'package' \| 'off' \| 'no_sessions' \| 'shop_not_live' } (package = its package has no Appointments). |
| `SESSION_FULL` | 409 | Every token of the session is taken. details: { canAddExtra } (shop side only true). |
| `SESSION_UNAVAILABLE` | 404, 409 | No such session that day, it is closed or over, or the day is outside the booking window. details: { reason } |
| `APPOINTMENT_LIMIT` | 409 | Too many active tokens at this shop that day. details: { limit } |
| `APPOINTMENT_STATE_INVALID` | 409 | That status change isn't allowed. details: { status, allowed } |
| `OWN_SHOP_APPOINTMENT` | 403 | Owners and staff can't book a token at their own shop. |

**Videos (U-24 – U-27, S-20, A-11a)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `VIDEO_LINK_INVALID` | 422 | Not a YouTube Shorts / watch / youtu.be link. |
| `VIDEO_UNAVAILABLE` | 422 | YouTube says the video is private, removed or can't be embedded. |
| `VIDEO_ALREADY_POSTED` | 409 | This YouTube video is already on Adsapp. |
| `VIDEO_POSTING_BLOCKED` | 403 | A manager stopped this account from posting videos. |
| `VIDEO_NOT_FROM_CHANNEL` | 422 | The video isn't from the creator's approved channel. details: { channel } |

**Creator programme (CR-01 – CR-18)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `CREATOR_REQUIRED` | 403 | Only approved creators can do this (post reels, the dashboard, reel requests). |
| `CREATOR_MIN_SUBSCRIBERS` | — | details: { minimum } |
| `CREATOR_REAPPLY_WAIT` | — | After a rejection. details: { reapplyAt } |
| `CREATOR_BLOCKED` | — |  |
| `CREATOR_APPLICATION_EXISTS` | — | An application is already waiting, or the user already is a creator. |
| `CHANNEL_ALREADY_CREATOR` | 409 | The channel already belongs to another creator. |
| `CODE_INVALID` | — | Unknown, switched-off or replaced code, or a revoked creator's. |
| `CODE_ALREADY_USED` | — | The account (or its phone) already used a creator code. |
| `CODE_WINDOW_CLOSED` | — | Creator codes are only for new accounts (within the setting's days). |
| `CODE_ENTRY_LOCKED` | — | Too many wrong codes. details: { retryAfter } |
| `REEL_REQUEST_LIMIT` | 409 | details: { limit } |

**Reports and moderation (U-20a, A-11, A-15)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `ALREADY_REPORTED` | 409 | One report per user per shop every 30 days. details: { retryAfter } (seconds) |
| `REPORTING_DISABLED` | 403 | The user lost the report option after repeated dismissed reports. |
| `CAPTCHA_REQUIRED` | 403 | The "confirm you're human" check (Cloudflare Turnstile) must be passed first: show the widget with `siteKey`, then send the same request again with `captchaToken`. Admin login: this email has had many wrong passwords. Code sends (/auth/otp/send, /auth/owner/signup/phone and /email): this IP or network has sent many codes in the last 10 minutes (audit SEC-2). Also when the token sent was missing, used or invalid. details: { siteKey } |
| `APPROVAL_DECIDED` | 409 | The approval request was already approved or rejected. details: { status } |
| `SUBSCRIPTION_CHANGED` | 409 | An extend or cancel request no longer fits: its subscription ended or the shop got a newer one after the request. The request was closed (rejected with this reason); nothing was changed. details: { reason } |

**WhatsApp order alerts (S-25)**

| Code | Status | Meaning / `details` |
|---|---|---|
| `WHATSAPP_UNAVAILABLE` | 503 | WhatsApp can't send right now: not set up yet, Meta is down, or today's code ceiling was reached. For phone login codes, offer email instead. |
| `WHATSAPP_NUMBER_NOT_VERIFIED` | 409 | Alerts can't be switched on before the alert number is verified with its WhatsApp code. |
| `WHATSAPP_PACK_UNAVAILABLE` | 409 | That credit pack isn't on sale (no price yet, or switched off). |
| `WHATSAPP_PACK_EXISTS` | 409 | A pack with that code already exists. |
