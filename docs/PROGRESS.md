# Backend progress

What the Adsapp API can do today, what was decided along the way, and what is still open. The spec is [PRD.md](PRD.md); the rules for working in the code are in [CLAUDE.md](../CLAUDE.md).

_Last updated: 19 November 2026._

## Summary

| Area | Requirement IDs | Status |
| --- | --- | --- |
| Login for end users, shop owners and staff | U-11, U-20, S-01 | Done, committed |
| Shop registration wizard, photo uploads, status card, go-live | S-02, S-03 | Done, committed (step 5 removed since: not committed) |
| Delivery add-on settings (delivery-only orders) | §4, S-02, U-16 | Done, not committed (the add-on itself is switched on by billing) |
| Staff logins | S-18 | Done, committed (plan downgrade needs billing to call it) |
| Admin login | A-01 | Done, committed |
| Admin accounts and the admin hierarchy | A-02 | Done, not committed |
| Items, offers, coupons, plan limits | S-05 – S-09 | Done, not committed |
| Claim coupon, coupon wallet, Redeem space | U-14, U-15, S-13 | Done, not committed |
| Public browse: feed, shops and map, banners, shop page, shared offer | U-04 – U-10, U-19 | Done, not committed |
| Profile, contact change, saved locations, follow, account deletion | U-12, U-18, U-20 | Done, not committed |
| Follower notifications | S-10, U-13 | Not started (follows exist; sending does not) |
| Orders | U-16, U-17, S-11, S-12 | Not started |
| Billing (Razorpay) | S-04 | Not started |
| Reports and moderation, admin views | U-20a, A-03 – A-16 | Not started |
| Insights | S-14, S-15 | Not started |

All checks pass: typecheck, lint, build and 184 unit tests. Every flow below was also run end to end against the local database, Valkey, file storage and Mailpit.

## Decisions made

1. **Shop owners and staff log in by phone or email OTP only.** "Continue with Google" is for end users. Until SMS is approved (DLT), test numbers `9000000001`–`9000000003` accept the code `123456` in development.
2. **Staff on a plan downgrade are paused, not deleted.** They come back automatically when the shop renews or upgrades.
3. **One super admin, created only on the server.** Everyone else is invited down the hierarchy super admin → admin → manager → support, and sets their own password from an emailed link.
4. **Orders are home delivery only, and only with the Delivery add-on.** There are no pickup orders. Delivery settings appear only after the shop buys the add-on, and only billing switches it on (no manual switch), so **no shop takes orders until billing is built**. When the add-on ends, the settings are kept but paused.
   **Store items are only for shops that take orders** (add-on active and delivery on). Other shops publish offers and coupons only, naming the items in the offer text. If a shop stops taking orders, its items are kept but hidden from customers and can't be edited until it takes orders again.
5. **How plan limits are counted:**
   - Plain store items are unlimited for shops that take orders.
   - "Offer items" are visible items with an offer price at the same time (Free 0, Basic 20, Premium 80).
   - "Coupons" are coupons switched on and not expired at the same time (Free 0, Basic 3, Premium 3).
   - Offers need a paid plan.
   - Limits are checked when something is created, published or switched on.
6. **After the first coupon is claimed:**
   - The offer's discount, terms and dates, and the coupon's expiry, are locked.
   - The coupon limit can only be raised.
   - Ending the offer or switching the coupon off stops new claims, but coupons already claimed stay valid until they expire.
7. **Priority ranking (Premium):** Premium shops come first inside each 1 km distance band. They never jump ahead of a shop that is a band nearer.
8. **"Offers only" and "Coupons only" are opposites:** "coupons" means offers with a coupon you can still claim; "offers" means the rest.
9. **Own shop:** owners and staff can't claim their own shop's coupons, and owners can't follow their own shop.
10. **Account deletion:**
   - It removes personal data and keeps an anonymous record, so shops' coupon counts stay right.
   - A shop owner can't delete their account while the shop exists; they contact support.
   - The same phone or email can sign up again later as a new account.

## Login (U-11, U-20, S-01, A-01)

| Who | How | Endpoints |
| --- | --- | --- |
| End user | Phone OTP, email OTP or Google. The account is created at the first login, with consent recorded | `POST /auth/otp/send`, `/auth/otp/verify`, `/auth/google` |
| Shop owner sign-up | Phone OTP, then email OTP. A phone or email that is already registered is refused before any code is sent | `/auth/owner/signup/phone` → `/phone/verify` → `/email` → `/email/verify` |
| Owner and staff login | Phone or email OTP. Google answers `OTP_LOGIN_REQUIRED` | `/auth/otp/send`, `/auth/otp/verify` |
| Admin | Email + password, then an emailed OTP. 5 wrong passwords lock the account for 15 minutes | `/auth/admin/login` → `/auth/admin/login/verify` |
| Everyone | Refresh, logout, current user | `/auth/refresh`, `/auth/logout`, `/auth/me`; admin: `/auth/admin/refresh`, `/auth/admin/logout` |

- **Access token:** a JWT that lasts 15 minutes.
- **Refresh token:** a rotating httpOnly cookie.
- **Session length:** admins are logged out after 30 minutes idle. Users and owners stay logged in up to 30 days.
- **Errors:** every error comes back as `{ code, message, details? }`. The codes are in `packages/shared/src/errors.ts`.

## Admin accounts (A-02)

| Who | Can create, edit, disable, re-enable and reset |
| --- | --- |
| Server script `pnpm admin:create` | The super admin only: create, reset password, or hand over (`ADMIN_REPLACE=yes`) |
| Super admin | Admins, managers, support |
| Admin | Managers, support |
| Manager | Support |
| Support | Nobody |

- **Only one super admin.** The database itself allows only one active super admin.
- **No acting on equals or above.** Nobody can act on themselves, a peer or anyone above them.
- **Invites:** invite links work once, for 48 hours.
- **Disabling** someone logs them out at once.
- **Activity log:** every action is recorded.

**Endpoints:** `GET`/`POST /admin/accounts`, `PATCH /admin/accounts/:id`, `POST /admin/accounts/:id/disable`, `/enable`, `/setup-link`, and the public `POST /auth/admin/setup-password`.

## Shops (S-02, S-03, S-18)

| Step | Endpoint |
| --- | --- |
| 1 Basics | `POST /shop`, then `PUT /shop/basics` |
| 2 Location (the area is set from the pin) | `PUT /shop/location` |
| 3 Photos, optional: shop-front photo, banner, up to 8 more (the step can be skipped) | `POST /shop/uploads`, then `PUT /shop/photos` |
| 4 Timings and contact | `PUT /shop/contact` |
| 5 Publish | `POST /shop/publish`: the shop goes live automatically 1 hour later |

**Delivery settings** (not in the wizard; only with the Delivery add-on): `GET /shop/delivery` returns the add-on status and settings. `PUT /shop/delivery` saves delivery on/off, delivery hours, time to deliver, distance (max 30 km), fee, minimum order and free delivery above. Without an active add-on it returns `DELIVERY_ADDON_REQUIRED`, and the app shows "Buy the Delivery add-on". The public shop page has a `delivery` block only while delivery is live.

- **Status card:** `GET /shop/status`.
- **Staff:** `GET`, `POST /shop/staff` and `DELETE /shop/staff/:id` (owner only).

## Items, offers and coupons (S-05 – S-09)

The owner and staff can use all of these.

| Endpoint | What it does |
| --- | --- |
| `GET /shop/items` | All items, hidden ones too, offer items first, plus `itemsEnabled` (false = the shop takes no delivery orders: items are read-only and hidden from customers) |
| `POST /shop/items`, `PUT /shop/items/:id` | Shops that take orders only (else `ITEMS_NEED_ORDERS`). Add or edit an item. Hide with `isHidden`; in stock on or off with `inStock`. An offer price makes it an offer item |
| `POST /shop/items/import` | Bulk add: the web app reads the CSV and sends up to 200 rows. All are added or none |
| `POST /shop/catalog/uploads` | Pre-signed upload for an item photo or offer poster |
| `GET /shop/offers` | Offers, newest first, with their state: draft, scheduled, live, paused, expired, ended or removed |
| `POST /shop/offers`, `PUT /shop/offers/:id` | Create (as a draft) or edit. Discount types: percent, flat (₹), buy X get Y, free item; linked items; valid from and to |
| `POST /shop/offers/:id/publish`, `/pause`, `/end` | Change state. Offers expire automatically at their end date |
| `PUT /shop/offers/:id/coupon`, `DELETE …/coupon` | Switch the coupon on (total limit, expiry) or off. One per person |

Errors: `ITEMS_NEED_ORDERS { reason: plan | addon | delivery_off }`, `PLAN_LIMIT_REACHED { resource, limit, plan }`, `OFFER_LOCKED`, `OFFER_STATE_INVALID`.

## Coupons for customers and the Redeem space (U-14, U-15, S-13)

| Endpoint | What it does |
| --- | --- |
| `POST /coupons/:couponId/claim` | Get a coupon, one per person, while it lasts. Returns an 8-character code and a QR token |
| `GET /me/coupons?status=active\|redeemed\|expired` | The wallet, with each shop's location (for the distance), opening hours and whether it's open now |
| `POST /shop/redeem/preview` | The shop types the code or scans the QR: shows the offer, the customer's first name and the expiry |
| `POST /shop/redeem` | One-tap redeem. A second try, on any device, gets `ALREADY_REDEEMED` |
| `GET /shop/redeem/recent` | The last 20 redemptions |

- **Claim errors:** `ALREADY_CLAIMED`, `COUPON_SOLD_OUT`, `COUPON_UNAVAILABLE`, `OWN_SHOP_COUPON`.
- **Redeem errors:** `NOT_YOUR_COUPON`, `COUPON_EXPIRED`.
- **Typed codes:** spaces, dashes and lower case are accepted, and the letters 0/O and 1/I/L are never used.

## Public browse (U-04 – U-10, U-19)

No login needed. The location is used for that one request and never stored.

| Endpoint | What it does |
| --- | --- |
| `GET /browse/feed?lat&lng&radiusKm&type&category&openNow&q&sort&page` | Live offers and coupons of live shops, nearest first, 20 per page |
| `GET /browse/shops?lat&lng&radiusKm&…` | Live shops for the list and the map, with how many live offers and coupons each has |
| `GET /browse/banners?lat&lng&radiusKm` | Area banners to show first |
| `GET /browse/shops/:slug` | The public shop page: photos, hours, open now, contact, offers, items with offer items first. Logged in, it also shows "following" and "already claimed" |
| `GET /browse/offers/:id` | A shared offer link |

- **Radius:** 1, 3, 5, 10, 20 or 30 km. Anything else gets a 400 error.
- **Search** matches the shop name, the offer title and item names.
- **Caching:** results are cached for 60 seconds, so a new or paused offer shows up in the feed within a minute.

## Profile (U-12, U-18, U-20)

| Endpoint | What it does |
| --- | --- |
| `GET`, `PATCH /me/profile` | Name, phone, email, and the switch for new-offer notifications |
| `POST /me/contact/otp`, `/me/contact/verify` | Add or change a phone or email: a code goes to the new one. Someone else's gets `PHONE_IN_USE` / `EMAIL_IN_USE` |
| `GET`, `POST /me/locations`, `PUT`, `DELETE /me/locations/:id` | Saved locations (Home, Work, …): a map pin and an address, up to 10. The first one is the default |
| `POST`, `DELETE /shops/:shopId/follow`, `PATCH …/follow` | Follow, unfollow, mute a shop. Tapping twice doesn't count twice |
| `GET /me/following` | Followed shops |
| `POST /me/delete/otp`, `POST /me/delete` | Delete the account after a code to your own phone or email. Logs out everywhere |

## Database changes

New migrations (ones already applied are never edited):
- `google_sign_in`
- `shop_staff`
- `drop_fssai`
- `saved_locations_drop_gstin`
- `shop_staff_disabled`
- `admin_hierarchy`
- `user_notify_offers`
- `delivery_only_orders` (removes pickup; adds the add-on date, delivery hours, time to deliver and free-delivery-above)

`pnpm db:seed` adds 12 categories, the pilot area **Kakkanad, Kochi** and the three plans. These are placeholders until the company confirms them.

## Open items

**Decisions needed from the company**
- Who the super admin is, and how many admins, managers and support staff are needed.
- Categories, the pilot area, plan prices (₹0 in the seed), the photo limit (8) and the Premium coupon limit (3 for now).

**Needed before launch**
- **SMS provider.** Owner sign-up needs real SMS (MSG91 after DLT approval).
- **Google client ID.** Create one in Google Cloud Console.

**For the billing module.** When a shop's plan changes, billing must:
- call `StaffService.applyPlanLimit(shopId)`.
- decide what happens to offers, offer prices and coupons above the new plan's limits. Today they stay as they are, and only new ones are blocked.

**For later modules**
- **Follower notifications (S-10, U-13):** publishing an offer sets `publishedAt` but notifies nobody yet.
- **Analytics events:** visits, claims and redemptions are not recorded as `ShopEvent`s yet, so insights have no data.
- **Banners:** shown in the feed, but nothing creates them yet. Slot purchase is P1; admin-made banners come with the admin module.
- **Orders:** when built, account deletion must also clear the delivery-address copy kept on orders.

**Not built yet**
- Resizing images to WebP.
- Admin pause/suspend/restore (A-04), reports (U-20a), approvals (A-15).
- Viewing the activity log (A-16).
- A job to delete expired sessions.
- Upload size and type checks can only be tested on staging (Spaces).

## For the frontend

- The full API is described at `/docs` (Swagger) when the API is running. Request and response shapes are zod schemas in `packages/shared/src`: `auth`, `shops`, `admins`, `catalog`, `coupons`, `browse`, `profile`.
- **Shared helpers:**
  - `isOpenAt(timings)`: open or closed in India time.
  - `discountLabel(offer)`: "20% off", "₹50 off", "Buy 2 get 1 free".
  - `formatRupees(paise)`.
  - `normalizeCouponCode(code)`.
- **Money** is always in paise (₹1 = 100).
- **Items and delivery:** show the Items section only when `itemsEnabled` is true. Show the delivery form only when `GET /shop/delivery` → `addon.active`; otherwise show "Buy the Delivery add-on" (or "Upgrade" when `addon.availableOnPlan` is false). The shop wizard has 4 steps, then publish.
- **Feed distance** is measured from a point rounded to about 1 km (for caching); compute the exact distance on the device from `shop.location`.
- **Admin panel** needs: login, the set-password page (token from the URL `#token=`), and the admin accounts page. Offer only the roles in `assignableRoles`.
