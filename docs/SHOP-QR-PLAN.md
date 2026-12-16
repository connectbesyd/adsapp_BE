# Shop QR code — plan (16 Dec 2026)

> **Built 16 Dec 2026, smaller scope (owner: "just create a QR when the user creates the shop").**
> Done:
> - The API's public shop endpoints take the slug or the id (`liveShopWhere`, with `isShopId` and `shopQrPath` in `@adsapp/shared`).
> - `/s/<id>` redirects to `/s/<slug>`.
> - The QR code holds `<site>/s/<shop id>`, on the public page too.
> - Wizard step 1 shows the QR sheet as soon as `POST /shop` creates the shop; closing it goes on to step 2.
> - Dashboard home has a "Shop QR code" quick link.
>
> Not built: the `/shop/qr` page, the print poster, the menu entry, the status-card button, the not-found text change and the customer in-app scanner (§2.4, §2.6, §2.7).

## What the owner asked for

When an owner creates their shop, they get a QR code. The QR code holds the shop's id (its UUID).
Anyone who scans it lands on that shop.

## What exists today

- `StampQr` (`apps/web/src/components/stamp-qr.tsx`) draws a QR code as a stamp in the brand colours.
  `downloadPng` saves it at 4× size for printing.
- `ShopQrSheet` (`apps/web/src/features/shop-page/shop-qr-sheet.tsx`) shows the QR code, a Share button and a Download button.
  It is opened only from the **public shop page** ("Share QR code" in `shop-hero.tsx`).
- That QR code holds `https://<site>/s/<slug>`, which is the shop's link by its short name. It does not hold the id.
- The owner dashboard has **no QR code for the shop**. The "Redeem" QR is a different thing: staff scan customers' coupon codes with it.
- The API finds a public shop only by slug: `GET /browse/shops/:slug` and `GET /browse/shops/:slug/items`, live shops only.
- Slugs are made once, when the shop is created (`makeSlug`: name + `-` + 4 characters). They never look like a UUID.
- The shop id exists from wizard step 1 (`POST /shop`). The owner app already has it as `OwnerShop.id`.

## Decision: what the QR code holds

**Recommended: a link that carries the UUID**: `https://<site>/s/<shop uuid>`.

A phone camera (Google Lens, the iPhone Camera app, any scanner app) opens a link straight away.
A QR code holding only the bare UUID would show 36 random characters, with nothing to tap.
With a link, a customer who has never heard of Adsapp still lands on the shop.
An Adsapp scanner, if we add one, reads the UUID out of the same link.

Why use the id and not the slug:
- The id never changes. A sticker printed today keeps working even if we ever let owners rename their link.
- It is what the owner asked for.

Old QR codes that hold `/s/<slug>` keep working, because that page does not change.

## How a scan works

```
phone camera → https://<site>/s/<uuid>
  → web server page /s/[slug]: the value is a UUID
  → GET /browse/shops/<uuid>   (API: finds the live shop by id)
  → redirect to /s/<slug>      (one page per shop; shared links and search see the same URL)
  → normal shop page
```

If the shop is not live yet (setting up, going live), or it is paused or suspended, the API answers NOT_FOUND.
The visitor sees the existing "This isn't on Adsapp right now" page.
We change its text slightly so it also fits "not open yet".

## Phase 1: backend (small; backend before frontend)

1. `PublicShopService.shop()` and `.items()` accept a slug **or** a UUID.
   If the value is a UUID, look the shop up with `where: { id, status: 'live' }`, otherwise with `where: { slug, status: 'live' }`.
   Nothing else changes: it is the same response, the same rate-limit guard and the same NOT_FOUND.
   The check is the UUID pattern, and no slug can match it.
2. Update the OpenAPI text for both endpoints: "slug or shop id (shop QR codes hold the id)".
3. Jest tests for the shop endpoint:
   - a live shop is found by id;
   - a not-live shop's id → NOT_FOUND;
   - an unknown UUID → NOT_FOUND;
   - a slug still works.
4. Add the new lookup to `docs/FRONTEND-API.md` in both repos.

No new table, no migration, no new endpoint.

## Phase 2: frontend (web app)

### 2.1 One place that makes the QR link
`lib/shop-link.ts`:
- `shopQrUrl(id)` → `${env.siteUrl}/s/${id}`;
- `isUuid(value)`.

Every shop QR code in the app uses `shopQrUrl`.

### 2.2 Shop page accepts the id
`app/(customer)/s/[slug]/page.tsx`: when the value is a UUID, load the shop and `redirect('/s/' + shop.slug)`.
The redirect is temporary, not permanent, so we keep the freedom to change slugs later.
`getShop` is unchanged, because the API accepts both.

### 2.3 Reusable QR card
Rework `ShopQrSheet` so it takes `id`, `slug` and `name`, and draws `shopQrUrl(id)`.
The shop's name goes under the stamp.
- Buttons: **Download** (PNG for printing), **Share** (sends the link to another app; no share count), **Print**.
- Pull the body out as `ShopQrCard` so the full page below can reuse it.
- The public shop page's "Share QR code" also switches to the id link, so every QR code for a shop is the same.

### 2.4 Owner's "Shop QR code" page: `/shop/qr`
- A large stamp, the shop name and "Scan to see our offers on Adsapp".
- Download, Share and Print buttons.
- **Print** prints an A5 counter poster from the same page, using print CSS: shop name, QR code, "Scan for offers and coupons" and the Adsapp brand. The rest of the dashboard is hidden when printing.
- A status line:
  - live: "Customers who scan this see your shop."
  - setting_up / going_live: "This QR code works from <go-live time>. Print it now, it won't change."
  - paused / suspended: "Scanning shows 'not available' until your shop is restored."
- Every dashboard login can open it (`ShopPermission.VIEW_SHOP`), because the code is public.

### 2.5 The owner gets the QR code when the shop is created
- **After Publish** (wizard step 5): the wizard goes to `/shop/qr?new=1` instead of `/shop`.
  That page shows "Your shop is published. Here is your shop's QR code", then a "Go to dashboard" button.
- **During setup**: the dashboard status card ("Finish setting up") gets a small "Your shop QR code" link once step 1 has made the shop.
- **Always**: add "Shop QR code" to the dashboard menu, with a QrCode icon next to "Shop profile".
  Add it to the home page's quick links too.
  Add a "QR code" button in the live status card next to "View shop page" and "Share".

### 2.6 Not-found text
Change the not-found text to: "This shop isn't open on Adsapp right now. It may not be live yet, may be paused, or the link may be wrong."

### 2.7 Optional, needs your yes: scanner inside Adsapp for customers
A "Scan" button in the customer app header uses the existing `QrScanner` (`features/redeem/qr-scanner.tsx`).
- It reads an Adsapp shop link, takes the UUID and opens the shop.
- Any other QR code gets "This isn't an Adsapp shop code".

Phone cameras already do this, so it is not needed for launch.

## Phase 3: tests

- Vitest:
  - `shopQrUrl` and `isUuid`;
  - `ShopQrCard` draws the id link, not the slug;
  - the `/shop/qr` status text for each shop status.
- Playwright e2e against the real API, following the "server decides" rule:
  owner creates a shop → publishes → `/shop/qr` shows a QR code whose link ends in the shop id.
  Then, with the shop made live, open `/s/<id>` → lands on `/s/<slug>`.
  A not-live shop's `/s/<id>` → the not-found page.
- Run `pnpm typecheck && pnpm lint && pnpm test` in both repos.

## Files touched

Backend:
- `apps/api/src/modules/browse/public-shop.service.ts` (+ spec)
- `browse.controller.ts` (OpenAPI text)
- `docs/FRONTEND-API.md`

Web:
- `lib/shop-link.ts` (new)
- `app/(customer)/s/[slug]/page.tsx`
- `app/(customer)/s/[slug]/not-found.tsx`
- `features/shop-page/shop-qr-sheet.tsx`
- `features/shop-page/shop-hero.tsx`
- `app/shop/(dashboard)/qr/page.tsx` (new)
- `features/shop-dashboard/qr-view.tsx` (new)
- `features/shop-dashboard/shop-shell.tsx`
- `features/shop-dashboard/home-view.tsx`
- `features/shop-dashboard/status-card.tsx`
- `app/shop/setup/[step]/page.tsx`
- `docs/FRONTEND-API.md`

Admin app: no change.

## Not in this plan

- Scan counts or scan statistics. Like shares, a scan is just opening a link (see "Share has no count").
- A QR code per offer. Offers already have their own share links.
