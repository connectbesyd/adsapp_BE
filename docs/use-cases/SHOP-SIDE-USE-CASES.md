# Shop side — use cases

What shop owners and shop staff can do in the shop dashboard (`/shop/*` inside the same web app, laid out for a phone at the counter and a laptop at the desk). Written 11 December 2026 against PRD v1.3, the server rules and the built screens. Three areas have their own document: [SHOP-APPOINTMENT-SYSTEM.md](SHOP-APPOINTMENT-SYSTEM.md) (tokens), [SHOP-DELIVERY-SYSTEM.md](SHOP-DELIVERY-SYSTEM.md) (items, orders, WhatsApp order alerts) and [USER-EVENTS-LISTING.md](USER-EVENTS-LISTING.md) (paid events, which owners can post too).

## 1. Who is on the shop side

| Who | How they get in | Notes |
| --- | --- | --- |
| **Owner** (the shop admin) | Signs up with a phone (WhatsApp code) **and** an email (email code). Logs in later with either, by code. Never Google | One phone and one email own one shop. Can also use Adsapp as a customer, except at their own shop |
| **Staff** | A login ID (`<name>@<shop>`) and password the owner creates. No phone, no email | Works only inside the dashboard, with the permissions below. Can't use customer features |

**What each can open**

| Area | Owner | Staff |
| --- | --- | --- |
| Home (status card, today's numbers) | ✅ | ✅ |
| Orders | ✅ | ✅ |
| Redeem | ✅ | ✅ |
| Offers & coupons, Items | ✅ | ✅ |
| Appointments: token board, walk-ins, sessions (staff: only the queues they handle) | ✅ | ✅ |
| Appointments: booking settings and queues | ✅ | ❌ |
| Shop profile, photos, location, timings, publish | ✅ | ❌ |
| Delivery settings, WhatsApp alerts, Area banners, Videos, Reel requests | ✅ | ❌ |
| Insights | ✅ | ❌ |
| Plan & billing, WhatsApp credits | ✅ | ❌ |
| Staff | ✅ | ❌ |
| Help (support tickets) | ✅ | ❌ |

The menu hides what a login can't open, and the server refuses it anyway ("You don't have access to this.", `FORBIDDEN`).

## 2. Screens

| Screen | Address |
| --- | --- |
| Sign up, log in (Owner / Staff tabs) | `/shop/signup`, `/shop/login` |
| Shop wizard | `/shop/setup/<step>` |
| Home | `/shop` |
| Orders, order detail | `/shop/orders`, `/shop/orders/<id>` |
| Redeem | `/shop/redeem` |
| Offers & coupons, new offer, new coupon-only post, offer detail | `/shop/offers`, `/shop/offers/new`, `/shop/offers/new-coupon`, `/shop/offers/<id>` |
| Items | `/shop/items` |
| Appointments (token board), booking settings | `/shop/appointments`, `/shop/appointments/settings` |
| Insights | `/shop/insights` |
| Shop profile | `/shop/profile` |
| Delivery | `/shop/delivery` |
| WhatsApp alerts | `/shop/whatsapp` |
| Area banners | `/shop/banners` |
| Videos | `/shop/videos` |
| Reel requests | `/shop/reel-requests` |
| Plan & billing | `/shop/billing` |
| Staff | `/shop/staff` |
| Staff: change my password | `/shop/account/password` |
| Help | `/shop/help`, `/shop/help/tickets/<id>` |

---

## 3. Joining Adsapp

### UC-S01 Sign up as a shop owner

**PRD:** S-01 · **Who:** anyone with a shop · **Screen:** `/shop/signup` (also linked from "List your business", `/business`)

1. Enter the mobile number. Adsapp first checks it isn't registered; if it is, the screen says "This is already registered on Adsapp. Log in instead." and **no code is sent**.
2. A 6-digit code arrives on WhatsApp. Type it.
3. Enter the email address. The same check runs first.
4. A 6-digit code arrives by email. Type it, and accept the terms.
5. The owner account is made and logged in. The shop wizard opens.

**Rules**
- Both contacts must be verified before the wizard opens. No Google sign-in for shops.
- The sign-up must be finished within 30 minutes of verifying the phone; after that it starts again ("Sign-up timed out. Start again with your phone number.", `SIGNUP_EXPIRED`).
- An email that belongs to another customer's account is refused only **after** its code is typed ("This email belongs to another Adsapp account.", `EMAIL_IN_USE`), so the form can't be used to find out who uses Adsapp.
- Code limits are the same as customer login (5 minutes, 5 tries, resend waits, daily caps, the "are you human" check).
- Field teams sign shops up with the same form, using the owner's phone and email codes.

### UC-S02 Log in

**PRD:** S-01, S-18 · **Screen:** `/shop/login`

- **Owner tab:** phone or email → code → the dashboard. An owner who hasn't started the wizard is sent to it.
- **Staff tab:** login ID + password. The first time, the staff member must set their own password (8+ characters) and accept the terms.

| Situation | What the person sees | Code |
| --- | --- | --- |
| Wrong login ID or password (same answer for both) | "Wrong login ID or password." | `INVALID_CREDENTIALS` |
| Too many wrong passwords from this network | "Too many wrong passwords. Try again in N minutes." | `ACCOUNT_LOCKED` |
| First login with a temporary password | "Set a new password to continue." | `PASSWORD_CHANGE_REQUIRED` |
| The package no longer allows this staff login | "This staff login is paused because the shop's plan has no staff logins." | `STAFF_DISABLED` |
| Owner tries Google on the customer login | "Shop accounts log in with a phone or email code." | `OTP_LOGIN_REQUIRED` |

### UC-S03 Set up the shop (wizard)

**PRD:** S-02 · **Who:** owner · **Screen:** `/shop/setup/<step>` · about 5 minutes, saved after every step

1. **Basics:** shop name, category (from icons), short description, logo (optional). No GSTIN, FSSAI or other documents.
2. **Location:** "Use my location" drops the pin from GPS, or search for the area; drag the pin to the door. Type the address (required), landmark and the 6-digit **PIN code**, which must be a real India Post PIN code. Anywhere in India.
3. **Photos (optional):** shop-front photo ("with the name board visible"; on a phone the camera opens), a banner for the top of the shop page, more photos. The step can be skipped; without photos the app shows the category's picture.
4. **Timings and contact:** opening hours per day (default 9 AM–9 PM, more than one period a day allowed), weekly holiday, WhatsApp number (filled in from the verified phone), landline (optional).
5. **Preview and publish:** the shop page exactly as customers will see it.

**Photo rules (every upload in the dashboard):** JPG, PNG or WebP up to 10 MB. The server checks it is a real picture, turns it upright, removes GPS and camera data, and makes small, medium and large copies. Logos are square (at least 128 px). Photos uploaded but never saved are deleted after a day.

| Situation | What the owner sees | Code |
| --- | --- | --- |
| Pin outside India | "This place is outside India. Move the pin." | `OUTSIDE_SERVICE_AREA` |
| PIN code not in India Post's list | "Unknown PIN code" on the field | `VALIDATION_FAILED` |
| Category not in the list | "Pick a category from the list." | `CATEGORY_INVALID` |
| A photo that isn't a picture, too small or too big | The server's reason, e.g. the picture is under the minimum size | `MEDIA_INVALID` |
| Photo processing busy | "We couldn't prepare this photo right now. Please try again." | `MEDIA_NOT_READY` |
| The owner already has a shop | "You already have a shop on Adsapp." | `SHOP_ALREADY_EXISTS` |

### UC-S04 Publish and go live

**PRD:** S-02, S-03 · **Who:** owner

1. On the preview, accept the shop terms and tap **Publish my shop**.
2. The status becomes **Going live** with "Your shop goes live at [time]" and a countdown (1 hour; an admin setting).
3. During the wait the owner can add offers, coupons and items; they all go live with the shop. Edits don't restart the timer.
4. When the hour is up the shop is **Live** — no admin approval. The owner gets "Your shop [name] is live on Adsapp! Add your first offer." in-app and by email.

**Rules:** publishing needs the name, category, location (pin + PIN code), opening hours and WhatsApp number. Photos are not needed. A missing piece blocks publishing ("A few details are still missing before you can publish.", `SHOP_INCOMPLETE`) and the status card lists what is missing with a link to its step.

### UC-S05 Read the status card

**PRD:** S-03 · **Who:** owner and staff · **Screen:** Home

| Status | Meaning | What the owner can do | Customers see the shop |
| --- | --- | --- | --- |
| Setting up | Wizard not finished | Continue where they stopped | No |
| Going live | Published; the 1-hour wait | See the countdown; add offers, coupons, items | No |
| Live | On Adsapp | Everything the package allows | Yes |
| Paused | A manager paused it, e.g. after checking reports | Read the reason; fix it or contact support | No |
| Suspended | Fraud or banned items | Contact support to appeal; the profile can't be edited | No |

Home also shows today's orders, coupons redeemed today, new followers, the package, and quick links.

### UC-S06 Edit the shop profile later

**PRD:** S-02 · **Who:** owner · **Screen:** Shop profile

The same steps as the wizard edit the profile any time (not while suspended: "Your shop is suspended. Contact support to appeal.", `SHOP_SUSPENDED`). A change of name, location or category applies at once and shows up in the managers' New shops list.

---

## 4. Package and billing

### What a package gives

A shop has **one package**: a level (Free, 5 posts, Basic, Premium) plus what it includes (Appointments, Delivery). The super admin sets every limit and price per package; these are the defaults.

| Package | Live offer posts | Coupons | Area banners | Staff | Queues | Delivery | Appointments |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Free | 0 | 0 | 0 | 0 | 0 | – | – |
| 5 posts + Appointments | 5 | 0 | 0 | 1 | 1 | – | ✅ |
| 5 posts + Delivery | 5 | 0 | 0 | 0 | 0 | ✅ | – |
| 5 posts + Appointments + Delivery | 5 | 0 | 0 | 1 | 1 | ✅ | ✅ |
| Basic | 10 | 3 | 0 | 1 | 0 | – | – |
| Basic + Appointments | 10 | 3 | 0 | 1 | 3 | – | ✅ |
| Basic + Appointments + Delivery | 10 | 3 | 0 | 1 | 3 | ✅ | ✅ |
| Premium | 80 | 3 | 3 | 1 | 0 | – | – |
| Premium + Appointments | 80 | 3 | 3 | 1 | 5 | – | ✅ |
| Premium + Appointments + Delivery | 80 | 3 | 3 | 1 | 5 | ✅ | ✅ |

| Feature by level | Free | 5 posts | Basic | Premium |
| --- | --- | --- | --- | --- |
| Listing: photos, map, timings, call, WhatsApp, followers | ✅ | ✅ | ✅ | ✅ |
| Followers told about new offers (3 a day per shop) | – | ✅ | ✅ | ✅ |
| Insights | Visitors, followers | Visitors, followers | All charts | All charts |
| Shop videos | 0 | 1 | 3 | 10 |
| Priority ranking (×1.5 in Popular; first in shop lists and banners) | – | – | – | ✅ |
| WhatsApp order alert credits a month (packages with Delivery) | – | 100 | 100 | 100 |

**How limits count:** *live offer posts* = published and not ended (drafts, paused, expired and ended don't count); *coupons* = switched on and not expired; *banners* = waiting for review, approved or paused, and not ended. Store items are **not** limited by the package (only by whether the shop takes orders, and an overall cap of 2,000 items per shop).

### UC-S07 Choose or switch a package

**PRD:** S-04, S-05 · **Who:** owner · **Screen:** Plan & billing

1. The screen shows the current package, what is used of each limit, and the packages on sale with monthly prices (excl. GST).
2. The owner picks one and pays through Razorpay Checkout (UPI or card) as a monthly subscription.
3. **Upgrade:** starts as soon as it is paid; the old subscription ends then.
4. **Downgrade:** shown as *scheduled*; it starts at the end of the paid month.
5. A GST invoice is made for every payment and emailed.

**Rules**
- A package with price 0 (other than Free) can't be bought.
- One checkout at a time per shop.
- If a renewal fails, the package lasts to the end of the paid month plus 3 grace days (admin setting).
- **Moving down never takes anything down:** live offers and coupons stay until they end, but nothing new can be published until the shop is under the new limit. Extra staff logins and queues are paused (not deleted) and come back after an upgrade.
- **Dropping to Free** pauses all live offers and staff until a paid package is back; then both resume.
- A shop that leaves Delivery keeps its delivery settings and items, hidden; a shop that leaves Appointments keeps the tokens already given.

| Situation | What the owner sees | Code |
| --- | --- | --- |
| Already on that package | "You already have this." | `ALREADY_SUBSCRIBED` |
| Not on sale / no price set | "This plan can't be bought right now." | `PLAN_UNAVAILABLE` |
| Another checkout is open | "A payment is already open for your shop. Finish or close it first." | `CHECKOUT_IN_PROGRESS` |
| An earlier checkout was paid after all | "This is already paid." | `CHECKOUT_ALREADY_PAID` |
| Payment can't be confirmed | "We couldn't confirm that payment. You haven't been charged twice." | `PAYMENT_INVALID` |
| Online payment not set up on this server | "Online payment isn't switched on yet." | `PAYMENTS_UNAVAILABLE` |
| Over a limit when publishing or adding | "Your package allows N live offers. Choose a bigger package to add more." (or coupons, banners, staff logins, shop videos, appointment queues) | `PLAN_LIMIT_REACHED` |

If the owner closes the page after paying, Razorpay's webhook still completes it; the billing screen re-reads the state when opened.

### UC-S08 Cancel renewal, see payments and invoices

**Who:** owner

- **Cancel renewal:** the package runs to the end of the paid month, then the shop moves to Free. A scheduled downgrade is cancelled with it.
- **Payments:** every payment with its GST invoice number, newest first; each invoice opens as a printable page.

---

## 5. Offers and coupons

### UC-S09 Create an offer

**PRD:** S-08 · **Who:** owner or staff · **Screen:** Offers & coupons → New offer

1. Title (3–100 characters).
2. **1 to 3 photos** (JPG, PNG, WebP; on a phone the camera or gallery opens). Drag to reorder; the first is the cover in the feed and in shared links.
3. Discount: **% off** (1–100), **flat ₹ off**, **buy X get Y**, or **free item**.
4. Terms (up to 1,000 characters), valid from and to (at most a year).
5. Linked items (optional, only for shops that take orders; others name the items in the text).
6. Pick the coupon design (classic, festive, paper, gold, neon) used if a coupon is added.
7. Save. A new offer is a **draft**.

**Rules**
- Creating a draft needs a package that allows offers (not Free).
- An offer can never be saved without a photo, and the last photo can't be removed ("Add at least one photo to the offer.", `OFFER_IMAGE_REQUIRED`).

### UC-S10 Publish, pause, resume and end an offer

**PRD:** S-05, S-10 · **Who:** owner or staff

| Offer state | Meaning |
| --- | --- |
| Draft | Saved, not published; doesn't use a slot |
| Scheduled | Published, valid-from still ahead |
| Live | Published and inside its dates; customers see it |
| Paused | Hidden; can be resumed |
| Expired | Its valid-to has passed (automatic) |
| Ended | Ended by the shop for good |
| Removed | Removed by Adsapp after a report; can't be switched on again ("Adsapp removed this. It can't be switched on again.") |

1. **Publish** a draft (or **resume** a paused offer): the server checks the live-offer limit at this moment.
2. **Followers are told** the first time the offer starts (bell alert), if the package includes follower alerts, at most 3 offer alerts a day per shop.
3. **Pause** hides it; **End** finishes it for good. Coupons already claimed stay valid until they expire.

### UC-S11 Add a coupon to an offer

**PRD:** S-09 · **Who:** owner or staff

1. On the offer, switch the coupon on: total number of coupons (1–100,000) and expiry (defaults to the offer's end, never later).
2. Customers get one coupon each, with a unique 8-character code and QR.
3. Followers are told when a coupon is added to an offer they were already told about.

**Rules**
- Uses one of the package's coupon slots (`PLAN_LIMIT_REACHED { resource: coupon }`); Free and 5-post packages have none by default.
- **Locked after the first claim:** the offer's discount, terms and dates and the coupon's expiry can't change; the number of coupons can only go up ("Someone already claimed this coupon, so the discount, terms and dates are locked.", `OFFER_LOCKED`).
- Switching the coupon off or ending the offer stops new claims; claimed coupons stay valid.

### UC-S12 Post a coupon-only post

**Who:** owner or staff · **Screen:** Offers & coupons → New coupon

1. Title, discount, terms, dates and a coupon design — **no photos**; the app draws the coupon card in the chosen design.
2. Set how many coupons to give, then publish ("Set how many coupons to give before publishing.", `COUPON_REQUIRED`).
3. It shows in the feed as a coupon; customers scratch to reveal the code; followers are told as for an offer.

**Rule:** counts against the package's **coupon** limit, not the offer limit.

### UC-S13 Redeem a coupon at the counter

**PRD:** S-13 · **Who:** owner or staff · **Screen:** Redeem

1. Scan the customer's QR with the device camera, or type the 8-character code.
2. The screen shows the offer, the customer's first name and the validity.
3. One tap confirms. The coupon is redeemed on every device at once.
4. The last 20 redemptions are listed below.

| Situation | What the shop sees | Code |
| --- | --- | --- |
| Scanned twice | "This coupon was already redeemed." (with the time) | `ALREADY_REDEEMED` |
| Another shop's coupon | "This code isn't a coupon from your shop." | `NOT_YOUR_COUPON` |
| Past its expiry | "This coupon has expired." | `COUPON_EXPIRED` |

---

## 6. Items, orders and appointments (summaries)

### UC-S14 Store items

**PRD:** S-06, S-07 · Detail: [SHOP-DELIVERY-SYSTEM.md](SHOP-DELIVERY-SYSTEM.md)

Only shops that **take orders** (a package with Delivery, paid, and delivery switched on) add items: name, photo, category, price, optional offer price, in stock on/off, hide; bulk add by CSV (up to 200 rows at once). Items with an offer price are listed first. When the shop stops taking orders, items are kept, hidden from customers and read-only.

### UC-S15 Take home-delivery orders

**PRD:** S-11, S-12, S-25 · Detail: [SHOP-DELIVERY-SYSTEM.md](SHOP-DELIVERY-SYSTEM.md)

New orders arrive on the Orders board (refreshes every 15 seconds, with a sound), in the bell, and — with WhatsApp alerts on — as a WhatsApp message. The shop accepts or declines, then moves the order to preparing, out for delivery and delivered. Cash on delivery.

### UC-S16 Run the token board

**PRD:** S-21 – S-23 · Detail: [SHOP-APPOINTMENT-SYSTEM.md](SHOP-APPOINTMENT-SYSTEM.md)

With a package that includes Appointments: queues for each doctor, chair or bay; weekly sessions; customers book tokens and see a time window; the board shows exact times and phones; walk-ins, extra tokens, approve, done, no-show, close a day for leave.

---

## 7. Grow

### UC-S17 Read insights

**PRD:** S-14, S-15 · **Who:** owner · **Screen:** Insights

1. Daily line charts for 7, 30 or 90 days, with totals and the change against the previous period.
2. Free and 5-post packages see **visitors** and **followers**; Basic and Premium see all: followers, visitors, likes, coupon clicks, item clicks, buyers (and orders and redemptions).
3. **Per offer:** views, likes, coupon clicks, claims, redemptions, orders; and each offer's daily chart.

**Definitions:** *visitors* = people who opened the shop page, once per person or device per shop per day; *buyers* = different people who had an order delivered or redeemed a coupon. Numbers update every 15 minutes. Shares are not counted.

### UC-S18 Run area banners (Premium)

**PRD:** S-24, A-11c · **Who:** owner · **Screen:** Area banners

1. Add a banner: a 1600 × 600 picture (cropped to 8:3, at least 1200 × 450), optional link to one of the shop's current offers, start and end dates (up to 30 days; a linked banner must end by the offer's end).
2. It waits for a manager's review. The owner sees the state: **waiting**, **scheduled**, **showing**, **rejected** (with the reason), **paused**, **removed**, **ended**.
3. Approved banners show at the top of the feed for people whose search circle comes within 10 km of the shop.
4. **End** stops a banner at once and frees its slot.

**Rules**
- Only Premium packages have banner slots (3 by default).
- Editing an approved banner sends it back to review. A paused, removed or ended banner can't be edited ("That can't be done to this banner in its current state.", `BANNER_STATE_INVALID`).
- When the shop leaves Premium its banners stop showing, and come back if it returns to Premium inside their dates.

### UC-S19 Add shop videos

**PRD:** S-20 · **Who:** owner · **Screen:** Videos

1. Paste a YouTube Shorts link; Adsapp checks it with YouTube and shows a preview.
2. The video is placed at the shop's pin and tagged to the shop: it shows on the shop page and in the Videos feed.
3. Edit the caption, hide or show it (showing takes a slot), or delete it.

**Rules:** YouTube links only — Adsapp never hosts video files. The package limits live videos (Free 0, 5 posts 1, Basic 3, Premium 10; `PLAN_LIMIT_REACHED { resource: shop_video }`). Reports and moderation work as for creator videos. With the creator programme on, shop videos need no approval and rank with 0 creator points.

### UC-S20 Ask creators for a reel (reel requests)

**PRD:** CR-12 · **Who:** owner of a live shop · **Screen:** Reel requests · **Needs:** reel requests switched on by Adsapp

1. Post a request: title (80), what the shop wants (1,000), what it offers the creator (optional, 200, free text), 0–3 photos, creator categories (optional), end date (up to 30 days).
2. Approved creators near the shop see it in their dashboard, nearest first. Nobody else sees it.
3. The dashboard shows views and Call / WhatsApp taps per request.
4. Edit, close or delete it; it closes by itself at the end date.

**Rules:** free to post; at most 3 open requests ("You can have up to 3 open reel requests.", `REEL_REQUEST_LIMIT`). Adsapp takes no part in the deal: no chat, no payment, no commission. A manager can remove a reported request.

### UC-S21 Post an event as a shop

**PRD:** U-31 · Detail: [USER-EVENTS-LISTING.md](USER-EVENTS-LISTING.md)

An owner (not staff) can post a paid event like any customer, and tick "Show this event on my shop's page" to tag it to their own shop.

---

## 8. Team and help

### UC-S22 Add and manage staff logins

**PRD:** S-18 · **Who:** owner · **Screen:** Staff

1. **Add staff:** name and an optional username. Adsapp shows the **login ID** (`<username>@<shop>`) and a **temporary password once**; the owner passes them on.
2. The staff member logs in on the Staff tab and sets their own password.
3. **Reset password:** gives a new temporary password, unlocks the login and logs the person out everywhere.
4. **Remove:** access ends at once; the person's name stays on past orders and redemptions.
5. For clinics, the owner can tie a staff login to one or more queues in the booking settings (a doctor's login then sees only their tokens).

**Rules**
- At most the package's staff logins (1 on paid packages by default; none on Free or 5 posts + Delivery).
- If the package allows fewer (downgrade, Free, or Adsapp lowers the limit), the newest logins are **paused, not deleted**, and come back after an upgrade or renewal.
- 10 wrong passwords from one network lock that network out of the login for 15 minutes; 100 from all networks lock the login itself.
- A username already used in the shop: "That username is taken in your shop. Try another." (`STAFF_USERNAME_TAKEN`).

### UC-S23 Change my staff password

**Who:** staff · **Screen:** `/shop/account/password`

Current password + new password (8+ characters). A forgotten password is reset by the owner (UC-S22).

### UC-S24 Raise a support ticket

**PRD:** S-16 · **Who:** owner · **Screen:** Help

Raise a ticket, see replies, add a message (re-opens a resolved ticket). The ticket is linked to the shop.

---

## 9. When the shop is reported, paused or suspended

**PRD:** U-20a, A-04, A-11

- Customers can report a shop, offer, coupon or item. **Reports never pause a shop by themselves.** They go to the managers' queue; the 3rd different reporter alerts the managers.
- A manager can dismiss the reports, **warn** the owner, **remove** a piece of content, **pause** or **suspend** the shop, or **restore** it, always with a reason.
- The owner is told by email and in-app: "[Reason]. Contact support if you think this is a mistake."
- **Paused:** hidden from customers until restored. **Suspended:** hidden, the profile is locked, and upcoming tokens are cancelled.
- Managers also watch a **New shops** list (waiting to go live, and live in the last 7 days) and can pause an obviously fake shop before anyone sees it.

---

## 10. Alerts the shop gets

All in the dashboard's bell (browser push is not wired yet). Some also by email or WhatsApp, as marked.

| Alert | Who gets it |
| --- | --- |
| Shop is live | Owner (also email) |
| Shop paused, suspended or restored; warned after reports | Owner (also email) |
| New order #N (amount, items, area) | Owner and active staff; with WhatsApp alerts on, the alert number on WhatsApp |
| Order cancelled by the customer (with the reason) | Owner and staff |
| New booking (token, queue, "approve it" when manual) | Owner and the staff who handle that queue |
| Booking cancelled by the customer | Owner and the staff who handle that queue |
| Banner approved, rejected, paused, restored or removed | Owner |
| WhatsApp credits low (20 left) or used up; a WhatsApp alert that failed | Owner |
| "[Package] package active", "Your [package] package has ended", "Delivery active / ended", "Appointments active / ended" | Owner (also email) |

## 11. Limits at a glance

| Limit | Value |
| --- | --- |
| Shops per owner | 1 (one phone + one email) |
| Go-live wait | 1 hour (admin setting) |
| Offer photos | 1 to 3 |
| Offer length | Up to 1 year |
| Coupons per offer | 1 coupon, 1 to 100,000 claims, 1 per customer |
| Items per shop | 2,000 (admin setting, up to 10,000); CSV import 200 rows at a time |
| Item and offer lists | 50 per page |
| Follower offer alerts | 3 a day per shop (admin setting) |
| Area banner | 1600 × 600, up to 30 days, Premium only |
| Reel requests | 3 open, up to 30 days |
| Staff password | 8+ characters |
