# Backend progress

What the Adsapp API can do today, what was decided along the way, and what is still open. The spec is [PRD.md](PRD.md); the rules for working in the code are in [CLAUDE.md](../CLAUDE.md).

_Last updated: 27 November 2026._

## Summary

| Area | Requirement IDs | Status |
| --- | --- | --- |
| Login for end users, shop owners and staff | U-11, U-20, S-01 | Done, committed |
| Shop registration wizard, photo uploads, status card, go-live | S-02, S-03 | Done, committed (step 5 removed since: not committed) |
| Delivery add-on settings (delivery-only orders) | §4, S-02, U-16 | Done, not committed (the add-on itself is switched on by billing) |
| Staff logins | S-18 | Done, committed (plan downgrade needs billing to call it) |
| Admin login | A-01 | Done, committed |
| Admin accounts and the admin hierarchy | A-02 | Done, not committed |
| Activity log (viewing, kept 1 year) | A-16 | Done, not committed (entries older than 1 year are deleted nightly) |
| Items, offers, coupons, plan limits | S-05 – S-09 | Done, not committed |
| Claim coupon, coupon wallet, Redeem space | U-14, U-15, S-13 | Done, not committed |
| Public browse: feed, shops and map, banners, shop page, shared offer | U-04 – U-10, U-19 | Done, not committed |
| Profile, contact change, saved locations, follow, account deletion | U-12, U-18, U-20 | Done, not committed |
| Billing: plans, Delivery add-on, Razorpay, GST invoices, plans admin | S-04, A-06 – A-09 | Done, not committed (needs Razorpay keys; until then the super admin grants plans by hand) |
| Orders: cart checkout, shop board, timeline | U-16, U-17, S-11, S-12 | Done, not committed |
| Notifications: bell, browser push, follower fan-out | S-10, U-13 | Done, not committed (push needs the FCM keys) |
| Insights: events, 15-minute rollup, charts, per-offer stats | S-14, S-15 | Done, not committed |
| Reports, moderation queue, pause / suspend / restore | U-20a, A-04, A-11 | Done, not committed |
| Admin views: overview, shops, users, look-up, cities/areas/categories, approvals | A-03, A-05, A-10, A-12, A-13, A-15 | Done, not committed |
| Support tickets | S-16, A-14 | Done, not committed |
| Videos: YouTube Shorts links by users and shops, radius feed, reports | U-24 – U-27, S-20, A-11a | Not started (added to the PRD 23 Nov; Instagram Reels are Phase 2, U-28) |
| Offer photos (1–3, required), likes and shares | S-08, U-05, U-19, U-29 | Done, not committed (PRD v1.2) |
| Saved offers and shops (private bookmark list) | U-39 | Done, not committed (12 Dec 2026; web app too) |
| Popular feed order (likes × nearness × freshness × Premium boost) | U-34, U-04, U-07 | Done, not committed |
| Paid local events: post, Events feed, likes, checkout, invoices | U-30 – U-32 | Done, not committed (paying needs Razorpay keys and an event price) |
| Event reports and event moderation | U-33, A-11b | Done, not committed |

All checks pass: typecheck, lint, build and 390 unit tests. Every flow below was also run end to end against a local database, Valkey, file storage and Mailpit; billing was run against a local Razorpay mock (95 end-to-end checks).

## Decisions made

1. **Shop owners log in by phone or email OTP only; staff with a login ID + password the owner made** (decided 21 Nov; no phone or email on staff logins). "Continue with Google" is for end users. Until WhatsApp is on (phone codes go by WhatsApp; no SMS), test numbers `9000000001`–`9000000003` accept the code `123456` in development.
2. **Staff on a plan downgrade are paused, not deleted.** They come back automatically when the shop renews or upgrades.
3. **One super admin, created only on the server.** Everyone else is invited down the hierarchy super admin → admin → manager → support, and sets their own password from an emailed link.
4. **Orders are home delivery only, and only with the Delivery add-on.** There are no pickup orders. Delivery settings appear only after the shop buys the add-on, and only billing switches it on (no manual switch; the super admin can grant it). When the add-on ends, the settings are kept but paused.
   **Store items are only for shops that take orders** (add-on active and delivery on). Other shops publish offers and coupons only, naming the items in the offer text. If a shop stops taking orders, its items are kept but hidden from customers and can't be edited until it takes orders again.
5. **How plan limits are counted:**
   - "Live offer posts" are offers published and not yet ended at the same time (Free 0, Basic 20, Premium 80). Drafts and paused offers don't count.
   - Store items are unlimited for shops that take orders, with or without an offer price.
   - "Coupons" are coupons switched on and not expired at the same time (Free 0, Basic 3, Premium 3).
   - Offers need a paid plan.
   - Limits are checked when something is published or switched on.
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
   - The address and phone copied onto the user's past orders, and order notes, are cleared too.
11. **Billing comes from subscription rows, never a flag.** Each Razorpay subscription is one row; the Delivery add-on is its own monthly subscription (its own mandate). `Shop.planCode` and `Shop.deliveryAddonUntil` are worked out from the rows (`billing-rules.ts`): a renewing subscription lasts to the end of the paid month **plus the grace days** (setting, default 3); a cancelled or hand-granted one lasts exactly to its end; when two overlap, the higher plan wins.
12. **Prices exclude GST; shops pay price + 18%.** Each payment gets a GST invoice number, consecutive per financial year (`ADS/26-27/000001`), an HTML invoice and an email copy. CGST + SGST when the shop is in the seller's state, else IGST.
13. **Switching plans** takes effect when the new plan is paid; the old subscription ends then (no proration in the MVP; the super admin can refund). **Cancelling** stops renewal: the plan runs to the end of the paid month. Cancelling the plan also ends the add-on. Subscribing again to a plan that is set to end starts the new one when the old one ends.
14. **When a shop drops to Free** (lapse, cancellation): live offers are paused with the reason "plan ended", staff logins are disabled, the add-on needs a paid plan so orders stop. Nothing is deleted. On a paid plan again, those offers and staff come back automatically. Lowering a plan's limits never deletes anything (A-09).
15. **Money is the super admin's.** An admin or manager asking to refund, extend or cancel creates an approval request instead; support asking to remove content too (A-15). Extending adds a hand-granted period after the current one, so Razorpay's dates are never touched.
16. **Shops set up by hand are left alone.** The 15-minute expiry job only touches shops that have subscription rows (demo shops whose plan was set directly in the database keep it).
17. **Followers hear about an offer once,** when it starts (also for scheduled offers), and about a coupon added later once. Not when the shop isn't live, the plan doesn't notify followers, or the shop already sent its daily cap (setting, default 3). Muted shops and users with offer notifications off are skipped.
18. **Orders:** one shop per order, cash on delivery, re-priced on the server at the offer price; the address must have a line and area and be inside the delivery distance; inside the delivery (and opening) hours; at or above the minimum order. The phone the shop calls is the account's, or a `contactPhone` sent with the order. The customer can cancel only before the shop accepts. Up to 10 orders per user per day.
19. **Insights:** visitors count once per person or device per shop per day; claims, redemptions, orders and buyers come from the claim and order tables (exact); a period total is the sum of its days. Free shops see followers and visitors only.
20. **Reports:** a shop is never paused automatically (the 3rd reporter alerts the managers); a user with 3 dismissed reports in 90 days loses the report option (an admin can give it back).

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

## Activity log (A-16)

`GET /admin/activity-log` shows who did what and when, newest first.

- **Who sees what:** super admin and admin see every entry, including those from the server script; a manager sees their own and their support team's; support sees only their own.
- **Filters:** `actorId`, `action` (starts with, e.g. `admin.` for every admin action), `targetType`, `targetId`, `from` and `to` (inclusive dates).
- **Pages:** 50 by default, up to 100 (`limit`). Pass `nextCursor` as `cursor` for older entries; it is `null` on the last page.
- **Each entry:** the admin (id, name, email, role; empty for system actions), the action, the target, the before and after values, the IP address and the time.
- **Read only:** entries are written by the admin actions themselves, in the same transaction as the change.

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
| `POST /shop/items`, `PUT /shop/items/:id` | Shops that take orders only (else `ITEMS_NEED_ORDERS`). Add or edit an item. Hide with `isHidden`; in stock on or off with `inStock`. An offer price lists it first (not limited by the plan) |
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

## Billing (S-04, A-06 – A-09)

Shop owner only (staff can't see billing).

| Endpoint | What it does |
| --- | --- |
| `GET /plans` | Public: plans with prices excl. and incl. GST, limits, the add-on price, `paymentsEnabled` |
| `GET /shop/billing` | Current plan, the subscription giving it, the Delivery add-on, limits used (live offers, coupons, staff) |
| `POST /shop/billing/subscribe { plan }` | Basic or Premium: creates the Razorpay subscription and returns what Checkout needs (`razorpaySubscriptionId`, `keyId`, amount) |
| `POST /shop/billing/delivery-addon` | The same for the Delivery add-on (any plan, Free included; separate from the plan) |
| `POST /shop/billing/verify` | Checkout's `razorpayPaymentId`, `razorpaySubscriptionId`, `razorpaySignature`: signature checked, subscription read back from Razorpay, plan starts |
| `POST /shop/billing/cancel`, `/delivery-addon/cancel` | Stop renewing; runs to the end of the paid month. Each cancels only its own subscription (cancelling the plan keeps the add-on) |
| `GET /shop/billing/payments`, `GET …/payments/:id/invoice` | Payments with GST invoice numbers; the invoice as an HTML page |
| `POST /webhooks/razorpay` | Razorpay only: signature-checked, stored by event id, processed once |

Admin: `GET /admin/plans` (all roles), `PATCH /admin/plans/:code` and `GET`/`PATCH /admin/settings` (super admin: add-on and banner slot prices, grace days, notification cap); `GET /admin/subscriptions?view=all|expiring|payment_failed`, `POST /admin/subscriptions/grant` (super admin, no Razorpay), `POST /admin/subscriptions/:id/extend`, `/cancel`; `GET /admin/payments`, `POST /admin/payments/:id/refund`; `GET /admin/revenue?groupBy=day|month|plan|area&format=csv` (support can't export). Extend, cancel and refund answer `{ status: 'done' | 'requested', approvalId }`.

Errors: `PAYMENTS_UNAVAILABLE`, `PAYMENT_INVALID`, `ALREADY_SUBSCRIBED`, `PLAN_UNAVAILABLE`, `ADDON_NEEDS_PLAN`, `NO_SUBSCRIPTION`, `REFUND_INVALID`.

## Orders (U-16, U-17, S-11, S-12)

| Endpoint | Who | What it does |
| --- | --- | --- |
| `POST /orders` | Customer | `{ shopId, addressId, items: [{ itemId, quantity }], note?, contactPhone?, expectedTotal? }`; answers the order with its totals |
| `GET /me/orders?status=all\|active\|past`, `GET /me/orders/:id` | Customer | List, and detail with the status timeline |
| `POST /me/orders/:id/cancel` | Customer | Only while `placed` |
| `GET /shop/orders?status=&from=&to=` | Owner, staff | Board with `counts.placed` / `counts.active`; customer name and phone |
| `GET /shop/orders/:id` | Owner, staff | Items, customer, address, note, totals, timeline, `nextStatuses` |
| `POST /shop/orders/:id/status { status, reason? }` | Owner, staff | placed → accepted → preparing (optional) → out_for_delivery → delivered; placed or accepted → rejected or cancelled (reason needed) |

Each move writes the timeline and the activity log and tells the customer; a new order alerts the owner and staff (bell + push). Errors: `ORDERS_UNAVAILABLE { reason }`, `NOT_DELIVERING_NOW`, `OUTSIDE_DELIVERY_AREA { distanceM, radiusM }`, `BELOW_MIN_ORDER`, `ITEM_UNAVAILABLE { itemIds }`, `PRICE_CHANGED { subtotal, deliveryFee, total }`, `ADDRESS_INCOMPLETE`, `PHONE_REQUIRED`, `OWN_SHOP_ORDER`, `ORDER_STATE_INVALID { status, allowed }`.

## Notifications (S-10, U-13)

Every logged-in account (customers, owners, staff, admins).

| Endpoint | What it does |
| --- | --- |
| `GET /notifications?unreadOnly&cursor` | The bell, newest first, with `unreadCount` |
| `GET /notifications/unread-count` | Badge |
| `POST /notifications/read { ids } \| { all: true }` | Mark read |
| `POST /notifications/push-tokens { token, device? }` | Save the browser's FCM token (moves to this account if it was another's) |
| `POST /notifications/push-tokens/remove { token }` | On logout or push off |

Sent: new offer / new coupon (followers), new order (owner + staff), order updates (customer), shop paused / suspended / restored / warned / content removed (owner), plan and add-on changes, payment failed (owner), report outcome (reporters), ticket replies, approval requests and decisions (admins). Push goes through FCM in batches of 500; tokens FCM reports as gone are deleted. Read notifications are deleted 90 days after they were sent.

## Insights (S-14, S-15)

| Endpoint | Who | What it does |
| --- | --- | --- |
| `POST /events { type, shopId, refId?, deviceId? }` | Anyone | `visit`, `offer_view`, `coupon_click` (refId = offer), `item_click` (refId = item). Always 204; bad or excess events are dropped |
| `GET /shop/insights?range=7\|30\|90` | Owner | Daily series, total and change vs the period before for followers, visitors, coupon clicks, item clicks, buyers, claims, redemptions, orders (Free: followers and visitors only) |
| `GET /shop/insights/offers?range=`, `GET /shop/insights/offers/:id?range=` | Owner | Per-offer views, coupon clicks, claims, redemptions, orders |

Claims, redemptions, follows and orders are recorded by the server. Events go into a Valkey list; the worker writes them every 10 seconds and rolls up yesterday and today every 15 minutes.

## Reports and moderation (U-20a, A-04, A-11)

| Endpoint | Who | What it does |
| --- | --- | --- |
| `POST /reports { targetType, targetId, reason, note?, photo? }` | Customer | Shop, offer, coupon, item or **event**. One per user per shop every 30 days, one per user per event (`ALREADY_REPORTED`); reasons must fit the target (`REPORT_REASONS`). The 3rd user with an open report alerts the managers; nothing is paused or hidden automatically |
| `POST /reports/uploads` | Customer | Pre-signed upload for the photo |
| `GET /admin/moderation?view=open\|handled` | All admin roles | Reports grouped by shop, most reporters first |
| `POST /admin/moderation/shops/:shopId/resolve { action, note, reportIds?, content? }` | Manager and above; support: `remove_content` as a request | `dismiss`, `warn`, `remove_content`, `pause`, `suspend`, `restore` |
| `POST /admin/shops/:id/pause`, `/suspend`, `/restore` | Manager and above | With a reason; the owner is told in the app and by email |
| `GET /admin/moderation/events?view=open\|handled` | All admin roles | Reported events, most reports first (A-11b) |
| `POST /admin/moderation/events/:eventId/resolve { action, note, reportIds?, blockPoster? }` | Manager and above; support: `pause` / `remove` as a request | `dismiss`, `pause`, `restore`, `remove` (no refund); `blockPoster` stops the poster posting events (`EVENT_POSTING_BLOCKED`). Works without reports too |

## Offer photos, likes and shares (S-08, U-05, U-19, U-29)

| Endpoint | Who | What it does |
| --- | --- | --- |
| `POST` / `PUT /shop/offers` | Owner, staff | **`images` (1–3 keys, cover first) replaces `poster`**; none → `OFFER_IMAGE_REQUIRED`. Publishing an old draft without a photo is refused too. Responses keep `poster` (= first photo) and add `images`, `likeCount` |
| `PUT` / `DELETE /offers/:id/like` | Customer (`user`, `owner`) | Idempotent; answers `{ liked, likeCount }`. Only live offers; owners can't like their own shop's (`FORBIDDEN`); 60 a minute |

Feed cards, the shop page and the offer page carry `images`, `likeCount` and `liked` (null for guests). Daily `likes` (from the like rows) are in the insights charts and per-offer stats. Shares are not counted (6 Dec 2026, migration `20261206120000_drop_share_counts` dropped the `share` event and the `shares` columns). Deleting an account removes its likes and lowers the counts.

## Saved offers and shops (U-39, 12 Dec 2026)

| Endpoint | Who | What it does |
| --- | --- | --- |
| `PUT` / `DELETE /offers/:id/save` | Customer (`user`, `owner`) | Idempotent; answers `{ saved }`. Only live offers of live shops (`NOT_FOUND`); at most 500 (`SAVE_LIMIT_REACHED { kind, limit }`); removing always works |
| `PUT` / `DELETE /shops/:shopId/save` | Customer (`user`, `owner`) | The same for live shops; at most 500 |
| `GET /me/saved/offers?page=` | Customer | 20 a page, newest save first; `available: false` for ended or removed offers and paused shops |
| `GET /me/saved/shops?page=` | Customer | 20 a page, newest save first; `isLive: false` for paused or suspended shops |

Feed cards and the offer page carry `saved`, the shop page `isSaved` (null for guests). Private: no count anywhere, the shop is never told. Account deletion deletes the saves. Migration `20261211194203_saved_offers_shops`.

## Popular feed order (U-34)

`GET /browse/feed?sort=popular` (the default; also `distance`, `newest`): score = (likes + 1) × 1/(1 + km/5) × 1/(1 + days/7) × 1.5 for shops whose plan has priority ranking. The three numbers are admin settings (`feedDistanceKm`, `feedFreshnessDays`, `feedPremiumBoost` in `PATCH /admin/settings`). The ranked list is cached 60 s and paged from the cache; `liked` is added after it, so a logged-in response is `Cache-Control: private, no-store`. Banners: Premium shops' first, then by their offer's score. The shops list keeps nearest first.

## Paid events (U-30 – U-32)

| Endpoint | Who | What it does |
| --- | --- | --- |
| `GET /events/pricing` | Anyone | `{ available, price, priceWithGst, maxDays }` |
| `POST /events/uploads` | Customer | Pre-signed PUT for one photo (`events/<userId>/…`) |
| `POST /events`, `PUT /events/:id`, `DELETE /events/:id` | Customer (not staff) | Draft with title, description, start/end, place (must be in an active area; `areaId` from the point), 1–3 photos, `tagMyShop` (owners). Must end within `eventMaxDays` (30). Once paid only title, description and photos change (`EVENT_LOCKED { fields }`). Delete never refunds |
| `GET /events/mine`, `GET /events/mine/:id` | Customer | Own events with `state` (draft, live, paused, ended, removed) and the payment / invoice number |
| `POST /events/:id/checkout` → Razorpay Checkout (`order_id`) → `POST /events/:id/checkout/verify` | Customer | Razorpay one-time order at the admin's `eventPrice` + GST. Verify checks the signature, reads the payment back and makes the event live; the `payment.captured` / `order.paid` webhook does the same if the browser never returns. Settling is once (row lock). If the event can't go live any more, the payment is refunded automatically (a failed refund alerts the team) |
| `GET /events/payments/:paymentId/invoice` | Customer | GST invoice billed to the poster |
| `PUT` / `DELETE /events/:id/like` | Customer | Like an event; posters can't like their own |
| `GET /browse/events?sort=popular\|distance\|newest&q=` | Anyone | Live events in the radius, same score as offers but no Premium boost; poster's first name only |
| `GET /browse/events/:id` | Anyone | A shared event |

The public shop page lists live events tagged to the shop (`events`).

## Admin views (A-03, A-05, A-10, A-12 – A-15)

| Endpoint | What it does |
| --- | --- |
| `GET /admin/overview` | New, going-live, live, paused, suspended shops; active, failed, expiring subscriptions; revenue this month; orders and coupons today; open tickets, reports and approvals |
| `GET /admin/shops?q&status&plan&areaId&categoryId`, `GET /admin/shops/new`, `GET /admin/shops/:id`, `PATCH /admin/shops/:id` | Directory, the new-shops monitor (waiting to go live, live in the last 7 days), detail, text edits on the owner's request |
| `GET /admin/users?q&role&status`, `GET /admin/users/:id`, `POST …/block`, `/unblock`, `/delete`, `/report-option` | Customers, owners and staff |
| `GET /admin/lookup?q=` | Order number (`#10234`), coupon code, phone, email or id |
| `GET`/`POST`/`PUT /admin/cities`, `/admin/areas`, `/admin/categories` | Cities, service areas (centre + radius) and categories |
| `GET /admin/approvals?status=`, `POST /admin/approvals/:id/approve`, `/reject` | The super admin's queue; others see their own requests |
| `GET /admin/tickets?status&assigned=me\|unassigned\|<id>`, `GET`/`PATCH /admin/tickets/:id`, `POST /admin/tickets/:id/messages { body, internal }` | Support tickets with internal notes |

Customers and owners: `POST /tickets`, `GET /tickets`, `GET /tickets/:id`, `POST /tickets/:id/messages`. Support sees masked phone numbers and emails.

## Background jobs (worker)

| Job | When | What |
| --- | --- | --- |
| `shop.go-live` | 1 hour after publishing | Shop live |
| `notify.followers`, `push.send` | On publish / new coupon | Follower fan-out, browser push |
| `analytics.flush` | Every 10 s | Buffered events → `shop_events` |
| `analytics.rollup` | Every 15 min | Daily shop and offer totals for yesterday and today |
| `billing.expire` | Every 15 min | Ends lapsed plans and add-ons |
| `maintenance.cleanup` | 03:00 India time | Activity log older than 1 year; sessions expired over a week ago; read notifications older than 90 days (unread ones are kept) |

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
- `staff_login_password`, `staff_no_contact`
- `billing_orders_moderation` (subscriptions: one row per Razorpay subscription with `kind` plan / delivery_addon, `amount`, `activated_at`; drops the unused add-on columns; payment period; `coupons.notified_at`)  and `drop_shop_auto_paused_at` (removes `shops.auto_paused_at`: no automatic pause)
- `offer_photos_likes` (`offers.poster` → `offers.images`, copied across; `like_count`; `offer_likes`; `share` event; daily `likes` / `shares`)
- `local_events` (`local_events`, `event_likes`)
- `event_payments` (`payments.shop_id` optional; `user_id`, `event_id`, `place_of_supply`; purpose `event`; notification type `event_update`; check `payments_payer_chk`)
- `event_reports` (`reports.shop_id` optional for event reports, check `reports_shop_chk`; new reasons; `users.can_post_events`)

`pnpm db:seed` adds 12 categories, the pilot area **Kakkanad, Kochi** and the three plans. These are placeholders until the company confirms them.

## Open items

**Decisions needed from the company**
- Who the super admin is, and how many admins, managers and support staff are needed.
- Categories, the pilot area, the photo limit (8) and the Premium coupon limit (3 for now).
- Plan prices and the Delivery add-on price: ₹0 in the seed; the super admin sets them in the admin panel (`PATCH /admin/plans/:code`, `PATCH /admin/settings`). Online subscribe answers `PLAN_UNAVAILABLE` while a price is ₹0.
- Grace days after a failed renewal (3 for now) and follower notifications per shop per day (3 for now): both admin settings.
- Proration when switching plans (none in the MVP).
- **Event price** (`eventPrice`, ₹0 until set: events can be drafted but not paid for), the longest an event can run (30 days) and the refund rule (refund only when a paid event can't go live).
- Feed ranking numbers: 5 km, 7 days, ×1.5 for Premium (admin settings).

**Needed before launch**
- **Phone codes by WhatsApp.** SMS/MSG91 was dropped on 7 Dec 2026: every phone OTP goes by the WhatsApp authentication template. Owner sign-up needs Meta business verification and the `adsapp_verification_code` template approved.
- **Google client ID.** Create one in Google Cloud Console.
- **Razorpay:** KYC, then `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and a webhook to `<API>/webhooks/razorpay` with `RAZORPAY_WEBHOOK_SECRET` (events: subscription.*, payment.captured, order.paid, payment.failed, refund.processed). Test once in Razorpay test mode: the flow was only run against a local mock.
- **Invoices:** the company's legal name, GSTIN, address and state (`INVOICE_SELLER_*`); SAC 998365 is used for the line. Have the accountant check the invoice format.
- **FCM:** a Firebase project and service account (`FCM_*`); the web app registers tokens with `POST /notifications/push-tokens`.
- `WEB_APP_URL` (https) for push and email links.

**Known limits**
- `payment.failed` webhooks are recorded only when Razorpay includes the subscription id; failed renewals are always tracked through `subscription.pending` / `halted`.
- A Razorpay subscription cancelled from the Razorpay dashboard keeps the plan until its paid month ends.
- Invoices are HTML (email and page), not PDF.
- Event invoices are billed to the poster with the event's state as place of supply: have the accountant confirm.
- Event payments were tested with unit tests only (no Razorpay keys); likes, the events feed, event reports and the rollup were also run against the local database.
- Offers saved before photos were required have none: they stay live, but must get a photo before they can be published again.

**Not built yet**
- Resizing images to WebP.
- Banners: shown in the feed, but nothing creates them yet (slot purchase is P1; admin-made banners next).
- Videos (U-24 – U-27, S-20, A-11a).
- Upload size and type checks can only be tested on staging (Spaces).

## For the frontend

- The full API is described at `/docs` (Swagger) when the API is running. Request and response shapes are zod schemas in `packages/shared/src`: `auth`, `shops`, `admins`, `catalog`, `coupons`, `browse`, `profile`, `billing`, `orders`, `notifications`, `insights`, `moderation`, `admin-panel`, `support`, `likes`, `events`.
- **Breaking (PRD v1.2):** the offer form sends `images` (1–3 keys from `POST /shop/catalog/uploads` with kind `poster`) instead of `poster`. Cards: swipe `images` in a 4:5 frame, heart = `PUT`/`DELETE /offers/:id/like` (asks for login), Share = phone share sheet only (no event).
- **Events:** draft → `GET /events/pricing` → checkout → Razorpay Checkout with `order_id` → verify. When `available` is false, show "Posting events opens soon".
- **Shared helpers:**
  - `isOpenAt(timings)`: open or closed in India time.
  - `discountLabel(offer)`: "20% off", "₹50 off", "Buy 2 get 1 free".
  - `formatRupees(paise)`, `withGst(paise)`.
  - `normalizeCouponCode(code)`.
  - `ORDER_TRANSITIONS`, `canMoveOrder(from, to)`; each shop order also carries `nextStatuses` for its buttons.
  - `maskPhone`, `maskEmail`, `indiaDate`.
- **Money** is always in paise (₹1 = 100).
- **Items and delivery:** show the Items section only when `itemsEnabled` is true. Show the delivery form only when `GET /shop/delivery` → `addon.active`; otherwise show "Buy the Delivery add-on" (or "Upgrade" when `addon.availableOnPlan` is false). The shop wizard has 4 steps, then publish.
- **Feed distance** is measured from a point rounded to about 1 km (for caching); compute the exact distance on the device from `shop.location`.
- **Paying:** `POST /shop/billing/subscribe` (or `/delivery-addon`), open Razorpay Checkout with `subscription_id = razorpaySubscriptionId` and `key = keyId`, then send Checkout's three values to `POST /shop/billing/verify`. When `paymentsEnabled` is false, show "Contact support to upgrade".
- **Cart:** keep it on the device, one shop at a time; send `expectedTotal`, and on `PRICE_CHANGED` show the new totals from `details`. On `PHONE_REQUIRED` ask for a phone and send it as `contactPhone`.
- **Insights events:** send `POST /events` from the browser (not from server rendering) when a shop page or offer opens, and on "Get coupon" and item taps. Guests send a random `deviceId` kept in local storage.
- **Push:** after the user allows notifications, register the FCM token; remove it on logout. Notification `link`s are paths: `/s/<slug>/offers/<id>`, `/orders/<id>`, `/shop/orders/<id>`, `/shop/billing`, `/help/tickets/<id>`, `/events/<id>`, `/events/mine`, and for admins `/moderation/events?event=<id>`.
- **Admin panel** needs: login, the set-password page (token from the URL `#token=`), the admin accounts page (offer only the roles in `assignableRoles`), and the screens for overview, new shops, shops, users, look-up, moderation, subscriptions, payments, revenue, plans and settings, approvals, tickets, cities, areas and categories. Extend, cancel and refund answer `status: 'requested'` for admins and managers: show "Sent to the super admin for approval".
