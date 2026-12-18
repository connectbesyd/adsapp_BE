# Adsapp — Product Requirements Document (PRD) v1.3

Nov 28, 2026 · @Sharon

Adsapp is a location-based marketplace where end users on a phone, tablet or laptop find nearby shops, their offers, coupons and banners, follow shops, place orders and redeem coupons in store. This PRD fixes the scope for a **web MVP live by 10 December 2026**, on a DigitalOcean setup built to scale; the native apps and the AI Offer Creative Studio follow in Phase 2.

| Item | Detail |
| --- | --- |
| Product | Adsapp — Local Shop Discovery & Offers Platform |
| Document | PRD v1.3 — replaces v1.2, v1.1, v1.0 and the scope in proposal PR-2026-002. New in v1.3: launch moved from 3 to 10 December 2026; the **creator programme** (section 9a) — users apply to become creators and a manager approves them; only creators post reels; each approved creator gets a code like `ADHI-25-W`, and a new user who signs up with it gets 10 coins (10 coins = ₹1); reels rank by how many users joined with the creator's code; shops post reel requests that nearby creators see. New in v1.2: every offer needs 1 to 3 photos (S-08); offers and events show as Instagram-style photo cards that users can like and share (U-05, U-19, U-29); anyone logged in can post a paid event (U-30 – U-33, A-11b); feeds put the most popular nearby posts first (U-34, section 10); user reports go to a manager, who decides whether to pause or remove a shop, video or event |
| Prepared by | Sharon |
| Prepared for | \[CLIENT COMPANY NAME\] |
| MVP window | Build started 14 November 2026. Launch: launch date not set yet; the company will announce it. Launch covers all of Kerala, then all of India about a week later (decided 7 Dec 2026). The 10 December date (moved from 3 December) no longer applies |
| MVP surfaces | Responsive web app (PWA) for end users, shop owner dashboard, admin panel |
| Phase 2 | Android + iOS app, AI Offer Creative Studio, online payment for orders, reviews, Instagram Reels in videos, creator programme (section 9a) |
| Backend | NestJS API, PostgreSQL + PostGIS, Valkey, Spaces — DigitalOcean Bengaluru (BLR1) |
| Status | Draft for client review |
| Updated 16 Dec 2026 | S-06 / U-16: item variants can differ by **up to 2 attributes** (e.g. cake Size × Flavour), each combination with its own price and stock; up to 30 per item |
| Updated 14 Dec 2026 | S-06 / U-16: store items can have **sizes** (e.g. tea powder 2 / 4 / 5 / 6 kg), each with its own price. S-08 / S-15: a post runs at most **90 days**, and **7 days after it ends** its photos and details are deleted; Insights keeps its numbers (both days are A-09 settings) |
| Updated 3 Dec 2026 | Section 4: plans and the Delivery add-on are replaced by 10 **packages**; every package's limits (posts, coupons, banners, staff, videos …) and price are set by the super admin (A-09) |

## 1. Product overview

### Problem

Most small shops promote offers through walk-in footfall, word of mouth and WhatsApp status, so their offers reach only people who already know them. Customers have no single place to see which nearby shops have a live deal right now. Shops also cannot see who is interested in them or which offers actually bring buyers.

### Solution

- **End users:** open Adsapp on any device, allow location, choose a radius up to 30 km, and see banners, nearby shops, offers and coupons, with the most popular nearby posts first. Each offer is a photo card, like an Instagram post, that users can like and share. Follow shops to get their new offers as notifications. Log in by phone OTP, email OTP or Google only to follow, like, order or claim a coupon.
- **Shop owners:** verify their phone and their email by OTP, register the shop with full details and go live at once, add offers with 1 to 3 photos each, coupons and in-store items, take orders, redeem coupons by code or QR, and track followers, visitors, likes, clicks and buyers on charts.
- **Events:** any logged-in end user or shop owner can post a local event — a fair, a festival sale, a concert — with 1 to 3 photos for a fee set by Adsapp; it goes live as soon as it is paid for and shows in the **Events** tab to everyone nearby until it ends.
- **Company admins:** four roles — one super admin, admins, managers and support — monitor and moderate shops, manage plans, subscriptions and payments, and help users.
- **Creators (Phase 2, section 9a):** local YouTube creators apply with proof of their subscriber count; once a manager approves them they post reels (YouTube Shorts links), share their creator code (for example `ADHI-25-W`) in their videos — a new user who signs up on Adsapp with it gets 10 coins — and see nearby shops' requests for ad reels. The more users join with a creator's code, the higher the creator's reels show nearby.
- **Premium shops (Phase 2):** the AI Offer Creative Studio turns an offer into a poster or banner, paid per image with credits.

### Vision

Become the default "what's on offer near me" app, launching across all of Kerala and then all of India about a week later (decided 7 Dec 2026), without a rebuild.

## 2. Goals, success metrics and non-goals

Success means the web MVP is live at launch (date to be set) with areas dense enough that users come back, and shops that renew because they can see followers, coupon use and orders. Targets marked \[TARGET\] are set with the company before day 3.

### Goals

1. Ship a working, responsive web MVP for end users, shop owners and admins by the launch date (not set yet), ready for Kerala-wide and then India-wide use.
2. Let end users find live offers, coupons and shops within a chosen radius of up to 30 km, with no login to browse.
3. Let shops turn interest into sales: followers, orders and fraud-proof coupons redeemed only at the shop.
4. Earn revenue from day one through paid packages, banner slots and paid event posts.
5. Build on a scalable backend so the native apps, new cities and more traffic need no rebuild.

### Success metrics

| Metric | Definition | 90-day target |
| --- | --- | --- |
| Live shops | Shops with status live (Kerala at launch, then India) | \[TARGET\] (plan: 100–200) |
| Paid conversion | Shops on Basic or Premium ÷ live shops | \[TARGET\] % |
| Weekly active users | Unique users or devices that open a shop, offer or coupon in a week | \[TARGET\] |
| Follows per shop | Average followers per live shop | \[TARGET\] |
| Coupon claim rate | Coupons claimed ÷ coupon views | \[TARGET\] % |
| Redemption rate | Coupons redeemed ÷ coupons claimed | \[TARGET\] % |
| Orders per week | Orders placed across all shops | \[TARGET\] |
| Paid events per week | Events paid for and gone live in a week | \[TARGET\] |
| Plan renewal | Shops renewing after first paid month | \[TARGET\] % |
| Nearby search speed | Feed response at 30 km radius, 95th percentile | under 500 ms server time; under 2 s on 4G |

### Non-goals for the MVP

- Native Android and iOS apps (Phase 2; the PWA installs on phones meanwhile).
- Online card or UPI payment for orders (MVP orders are home delivery, paid in cash on delivery).
- Third-party delivery partners; table or service booking.
- Ratings and reviews, Instagram Reels in videos and the AI Offer Creative Studio (Phase 2). Shops and users share videos only as YouTube Shorts links in the MVP (S-20, U-24 – U-27); **Adsapp does not host video uploads**.
- Loyalty points, referrals, Malayalam interface, multi-branch shops (add-ons). Creator coins (section 9a; 10 coins = ₹1) are Phase 2, and what users can spend coins on is not decided yet.
- Comments on offers: in the MVP users can like and share offers, but not comment on them.

## 3. Users, roles and permissions

Adsapp has three sides — end users, shop owners and company admins — and every permission is checked on the server, never in the browser. Guests have no account; a user row is created at the first OTP login.

| Role | Side | Main work |
| --- | --- | --- |
| Guest | End user | Browses banners, shops, offers, coupons and items within a radius |
| End user (logged in) | End user | Follows shops, likes offers and events, posts paid events, gets offer notifications, claims coupons, places and tracks orders, gets 10 coins for signing up with a creator code (section 9a) |
| Creator (Phase 2) | End user | An end user a manager has approved (section 9a). Keeps everything an end user can do, and also posts reels, gets a creator code to share and sees nearby shops' reel requests. Not a separate login |
| Shop owner | Shop | Shop profile, plan, offers, coupons, items, orders, coupon redemption, analytics, paid events |
| Super admin | Company | Exactly one person. Everything, including plan prices, refunds, approvals and system settings. Created only on the server by a script, never from the admin panel |
| Admin | Company | Runs the team when the super admin is away: invites and manages managers and support, plus everything a manager does |
| Manager | Company | Day-to-day operations: monitoring new shops, moderation, categories, banners, reports; invites and manages support |
| Support | Company | Helps users and shops: look-ups, profile fixes on request, tickets |

### Admin privilege matrix

| Permission | Super admin | Admin | Manager | Support |
| --- | --- | --- | --- | --- |
| Create, edit, disable admin accounts (only roles below your own) | Admins, managers, support | Managers, support | Support | No |
| Change plan prices, limits and system settings | Yes | No | No | No |
| Approve requests (refunds, removals) | Yes | No | No | No |
| Pause, suspend or restore shops | Yes | Yes | Yes | No |
| Hide or remove offers, coupons, items, banners, events, videos | Yes | Yes | Yes | Request only |
| Approve or reject creator applications; revoke a creator; switch off or replace a creator code; void fraudulent code sign-ups (section 9a) | Yes | Yes | Yes | No |
| Set the coins per code sign-up, the coin value (10 coins = ₹1) and the creator programme settings (section 9a) | Yes | No | No | No |
| Manage categories (places come from India Post pincodes) | Yes | Yes | Yes | No |
| View subscriptions and payments | Yes | Yes | Yes | View only, no amounts export |
| Issue refunds, extend or cancel subscriptions | Yes | Request only | Request only | No |
| Edit a shop's profile on the owner's request | Yes | Yes | Yes | Yes (logged) |
| Look up users, orders and coupons | Yes | Yes | Yes | Yes |
| Handle support tickets | Yes | Yes | Yes | Yes |
| Export reports (CSV) | Yes | Yes | Yes | No |
| View activity log | All | All | Own team | Own actions |

**Admin accounts.** There is exactly one super admin, created on the server by a script (`pnpm admin:create`), which can also reset its password or hand the role to someone else; the admin panel can never create, edit or disable the super admin. Everyone else is invited from the panel by someone above them: the super admin invites admins, managers and support; an admin invites managers and support; a manager invites support. Nobody can act on their own account, a peer or anyone above them. An invited person gets an email link (one use, 48 hours) to set their own password, then logs in with email, password and an email OTP. Disabling an account logs that person out at once.

Every admin action is written to the activity log with who, what and when; a request from an Admin, Manager or Support goes to the Super admin's queue for approval.

### Personas

- **Rani, 34, owns a ladies' boutique.** Posts on WhatsApp status today; wants walk-ins and phone orders during festival sales and wants to know who is interested. Main features: offers, coupons, followers chart, orders.
- **Arjun, 22, college student.** Looks for food and clothing deals within 5 km of campus on his phone, sometimes on a laptop. Will not install an app or sign up just to look. Main features: radius feed, follow, coupon wallet.
- **Company ops manager.** Checks new shops and reported content daily, watches subscriptions and failed payments, and assigns tickets to support staff. Main features: admin panel, subscriptions and payments views.

## 4. Packages and monetisation

Adsapp earns from monthly shop packages, extra banner slots, paid event posts and, from Phase 2, AI credit packs. A shop buys **one package** at a fixed monthly price; there are no separate add-ons. A package is a level (Free, 5 posts, Basic, Premium) plus what it includes (Appointments, Delivery). **Every package has its own limits and its own price, and the super admin sets all of them in A-09**: live offer posts, coupons, offer banners, staff logins, shop videos, priority ranking, follower notifications, all insight charts, the monthly price, and whether it is on sale. The values below are the defaults; a package with no price set can't be bought.

Package table decided 13 Dec 2026 (replaces the 3 Dec one; the three 5-post packages are kept off sale for shops already on them):

| # | Package | Live offer posts | Coupons | Offer banners | Staff logins | Store items (Delivery) | Orders a month (Delivery) | Appointments (tokens) | Price per month |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Free | 0 | 0 | 0 | 0 | – | – | – | ₹0 |
| 2 | Basic | 15 | 10 | 0 | 1 | – | – | – | \[PRICE\] |
| 3 | Basic + Appointments | 15 | 10 | 0 | 1 | – | – | Yes (3 queues) | \[PRICE\] |
| 4 | Basic + Delivery | 15 | 10 | 0 | 3 | 50 | 1,000 | – | \[PRICE\] |
| 5 | Basic + Appointments + Delivery | 15 | 10 | 0 | 3 | 50 | 1,000 | Yes (3 queues) | \[PRICE\] |
| 6 | Premium | 30 | 30 | 3 | 3 | – | – | – | \[PRICE\] |
| 7 | Premium + Appointments | 30 | 30 | 3 | 3 | – | – | Yes (5 queues) | \[PRICE\] |
| 8 | Premium + Delivery | 30 | 30 | 3 | 3 | 100 | 2,000 | – | \[PRICE\] |
| 9 | Premium + Appointments + Delivery | 30 | 30 | 3 | 3 | 100 | 2,000 | Yes (5 queues) | \[PRICE\] |

Store items each have an optional photo. Delivery packages include 100 WhatsApp order alerts a month (S-25). Orders a month count the shop's orders in the India calendar month, without rejected and cancelled ones; at the limit customers see that the shop can't take more orders this month. Premium packages show a **Premium** label on the shop's offer posts (feed, shop page, offer page).

Default features by level (also set per package in A-09):

| Feature | Free | 5 posts | Basic | Premium |
| --- | --- | --- | --- | --- |
| Shop listing: shop photo, banner image, Google Map location, timings, call and WhatsApp | Yes | Yes | Yes | Yes |
| Shown in nearby search; users can follow | Yes | Yes | Yes | Yes |
| Priority ranking in the feed, search and offer banners (×1.5 score boost, section 10) | No | No | No | Yes |
| "Premium" label on the shop's offer posts | No | No | No | Yes |
| Followers notified of new offers | — | Yes | Yes | Yes |
| Insights charts | Visitors and followers | Visitors and followers | All charts | All charts |
| Shop videos: YouTube Shorts links (S-20) | 0 | 1 | 3 | 10 |
| AI Offer Creative Studio (Phase 2) | No | No | No | Yes |
| Free AI credits each month (Phase 2) | 0 | 0 | 0 | \[N\] (default 10) |

Free is a listing only and always stays ₹0, on sale, with no offers, coupons or banners. The 5-post level is no longer sold (13 Dec 2026). Basic + Delivery and Premium + Delivery are sold on their own.

**Changing a package's limits** (A-09) applies at once to every shop on it. Lowering a limit never deletes anything: offers and coupons already live stay until they end, but no new one can be published or switched on until the shop is under the new limit. A lower staff limit disables the newest staff logins of every shop on the package (not deleted); a higher one brings them back. A new price applies to new subscriptions only; shops already paying keep their price until they switch.

**Switching package.** The owner chooses another package and pays; the switch takes effect when paid, and the old subscription ends then. The new package's limits apply from that moment. Moving down never takes offers down (as above); dropping to Free pauses all offers and disables staff until a paid package is back.

Orders are home delivery only, and only for shops whose package includes Delivery; there are no pickup orders. Store items are only for shops that take orders: a package with Delivery, paid, and delivery switched on. Other shops publish offers and coupons only, describing the items in the offer text; if a shop stops taking orders (package without Delivery, or delivery switched off), its items are kept but hidden from customers and can't be edited until it takes orders again. How the limits are counted: "live offer posts" are offers published and not yet ended at the same time; drafts, paused and ended offers don't count, so a shop can prepare a post and publish it when a slot is free; "coupons" are coupons switched on and not expired at the same time; store items are limited by the package (50 on Basic + Delivery, 100 on Premium + Delivery by default, with or without an offer price), never above the platform ceiling (admin setting, default 2,000), and only shops that take orders have items. Every limit is checked on the server when something is published or switched on.

**Delivery** comes only in packages that include it. It is the only way to take orders: customers order items for home delivery and pay in cash on delivery. The delivery settings open only while the shop's package includes Delivery: delivery on/off, delivery hours (e.g. 10 AM–8 PM), time to deliver (e.g. 30–45 min), delivery distance (up to 30 km), delivery fee, minimum order amount and free delivery above an amount. When the shop moves to a package without Delivery, or the package ends, the settings are kept but paused, and the shop's items are hidden until it is on a package with Delivery again. Delivery is switched on only by payment (billing); there is no manual switch. Shops that bought the old Delivery add-on keep it until it ends; it is no longer sold.

**Appointments** come only in packages that include them (section 7, S-21 – S-23): a token system; when the package ends, tokens already given out stay valid. A shop runs one or more **queues** (decided 11 Dec 2026): one per doctor of a clinic, salon chair or car-wash bay, each with its own sessions and token numbers; the customer picks the queue, then the session. Queues per shop are a package limit set by the super admin (defaults: 5 posts 1, Basic 3, Premium 5). The owner can tie a staff login to its own queues (a doctor's login sees only their tokens).

**Event posts** — \[EVENT PRICE\] per event, paid once through Razorpay with a GST invoice, by any logged-in end user or shop owner on any plan; events are not part of any plan's limits. The super admin sets the price and the most days an event can stay up (default \[30\]) in A-09; a new price applies only to events posted after the change. The event goes live as soon as the payment is verified. There is no refund when the poster deletes an event or a manager removes it for breaking the rules; if the payment went through but the event could not go live, it is refunded automatically.

### AI credits

- 1 credit = 1 generated image at standard size. A request for 4 variations costs 4 credits; an upscale or high-resolution export costs \[N\] extra.
- Premium plan credits are granted on each renewal date and **expire at the end of that billing period**. Purchased credits are valid for 12 months.
- Credits are spent oldest-expiring first: monthly credits before purchased ones.
- A failed or blocked generation refunds its credits automatically.
- If a Premium plan lapses, purchased credits are kept but frozen until the shop renews Premium.
- Credit packs are one-time Razorpay payments with a GST invoice.

| Credit pack | Credits | Price (incl. GST) |
| --- | --- | --- |
| Starter | 20 | \[PRICE\] |
| Festival | 60 | \[PRICE\] |
| Pro | 150 | \[PRICE\] |

Pricing rule: a credit's price should be at least 3× the AI provider's cost per image, so payment fees, failed retries and storage are covered. The final pack prices are set once the provider is chosen (section 12).

## 5. Key user journeys

End users browse freely and log in only at the moment of value — follow, claim a coupon or order; shops go live automatically 1 hour after they finish registration and publish only what their plan allows.

### End user: find, follow, order and redeem

1. Open Adsapp in the browser on a phone, tablet or laptop, or from the installed home-screen app. No login.
2. Allow location, type an area or drop a pin on the map, or pick a place (a locality with many shops, e.g. "Edappally · 142 shops", U-38).
3. Choose a radius: 1, 3, 5, 10, 20 or 30 km. Default 5 km; 30 km is the maximum.
4. See banners of shops near them first, then offers and coupons, most popular first — more likes rank higher, and nearer and newer posts get a lift (U-34) — and the shops running them, nearest first. Each offer is a photo card like an Instagram post: swipe through its photos, see how many people liked it, tap the heart to like it or **Share** to send it to friends. Switch between list and map; filter by category, offers only, coupons only, open now.
5. Tap a coupon or a shop to open the shop page: all its offers, coupons and items, with items on offer listed first; filter and sort them. A Report button on every shop and offer lets users flag fake or unwanted stores.
6. Tap **Follow**. From now on, every new offer or coupon from that shop arrives as a notification (in-app bell, plus browser push if allowed).
7. Tap **Like**, **Get coupon** or **Order**. If not logged in, verify a phone number or email by OTP, or continue with Google, then return to the same screen.
8. Coupon: it appears in the wallet with a unique code and QR. At the counter the shop owner scans the QR or types the code in the dashboard; it is redeemed instantly on every device.
9. Order: add items to the cart, choose a saved address, place the order for home delivery (cash on delivery in the MVP), and follow its status on the order timeline. Only shops whose package includes Delivery take orders.

### Creator: post a local video

At launch any logged-in user can post a video as below. Once the creator programme (section 9a) is live, only approved creators can post: a user first applies with proof of their subscriber count, a manager approves them, and they post from their creator dashboard; a creator also shares their creator code in the video, and new users who sign up with it get coins.

1. A logged-in user taps **Post a video** and pastes a YouTube Shorts link.
2. They choose where the video was made: current GPS, a place search or a pin on the map, anywhere in India. Optionally they tag the shop on Adsapp that the video is about.
3. Adsapp checks with YouTube that the video exists and is public, and shows a preview (thumbnail, title, channel). The user confirms and the video is live at once.
4. Anyone browsing near that place sees it in the **Videos** tab, nearest first, within the radius they chose (up to 30 km), and on the tagged shop's page. Tapping plays it inside Adsapp. With the creator programme, the Videos tab puts reels from creators whose code more new users signed up with first, with nearer and newer reels lifted (section 9a, Reel ranking).

### Anyone: post an event

1. A logged-in user or shop owner taps **Post an event**.
2. They add a title, description, start and end date and time, the place (current GPS, a place search or a pin on the map, anywhere in India) and 1 to 3 photos; an owner can tag their own shop.
3. They check the preview and the price, pay by UPI or card through Razorpay, and get a GST invoice by email.
4. As soon as the payment is verified the event is live: everyone within their chosen radius sees it in the **Events** tab and can like and share it, until it ends.
5. If users report it, a manager checks the event and pauses or removes it only if it breaks the rules.

### Shop owner: go live and sell

1. Enter a mobile number and verify it by a WhatsApp OTP, then enter an email address and verify it by email OTP. Both are required. If either is already registered, the owner is asked to log in instead before any OTP is sent.
2. Fill in the shop details wizard: basics, location, photos, timings and contact.
3. Preview the shop page and tap **Publish my shop**. The shop goes live automatically 1 hour later — no admin confirmation.
4. Choose Free, Basic or Premium and pay through Razorpay.
5. Add offers (each needs 1 to 3 photos) and the coupons attached to them, within the package's live offer posts; shops that take orders also add store items, with an optional offer price.
6. Followers are notified automatically when a new offer or coupon goes live.
7. With a package that includes Delivery, receive delivery orders: accept or reject, move them through preparing, out for delivery and delivered; see the full order history with a timeline for each order.
8. Redeem coupons in the Redeem space: scan the customer's QR with the camera or type the code.
9. Watch the charts: followers, visitors, likes, coupon clicks, item clicks and buyers over time.

### Company admin: run the platform

1. A manager checks newly registered shops and reported content, and pauses or suspends any shop that breaks the rules.
2. Managers and super admins watch subscriptions (active, expiring, payment failed) and every payment.
3. Managers moderate reported offers and banners; support staff answer tickets and look up users, coupons and orders.
4. The super admin handles refunds, plan prices, settings and approvals; admin accounts are invited down the hierarchy (super admin → admin → manager → support).

## 6. Functional requirements — end user web app

One responsive web app serves phones (from 360 px), tablets and laptops and installs to the home screen as a PWA. Priority: **P0** = in the MVP (live at launch), **P1** = Phase 2, **P2** = later or pending a company decision.

| ID | Requirement | Acceptance criteria | Priority |
| --- | --- | --- | --- |
| U-01 | Responsive on every device | Layouts for phone, tablet and laptop; bottom navigation on phones, side navigation on laptops | P0 |
| U-02 | Location | Browser GPS on consent; if denied or on a laptop, type an area or drop a pin; logged-in users can also pick one of their saved locations; last location remembered on the device | P0 |
| U-03 | Radius selector | 1, 3, 5, 10, 20, 30 km; default 5 km; server rejects anything above 30 km | P0 |
| U-04 | Area banners first | Approved banners of shops within \[10\] km (admin setting `bannerReachKm`) of the user's search circle show at the top, rotating: banners of shops whose package has priority ranking (Premium by default) first, then by the score of the offer they open (U-34); tap opens the shop or offer. A banner shows only while its shop is live and on a Premium package, inside its dates, and, if it opens an offer, while that offer is live | P0 |
| U-05 | Offers and coupons feed | Live offers and coupons from live shops inside the radius, most popular first (U-34), distance shown; 20 per page, infinite scroll. Each offer shows as a photo card like an Instagram post: shop logo and name, distance, the offer's photos in a 4:5 frame (swipe between up to 3, with dots), title and discount, a heart with the like count (U-29), a Share button (U-19), and Get coupon when the offer has one. Double-tapping the photo also likes it | P0 |
| U-06 | Shops list and map | Same results grouped by shop, shops nearest first; map view with pins; tap a pin for a shop card | P0 |
| U-07 | Filters and search | Category, offers only, coupons only, open now; search by shop, item or offer name; sort by Popular (default, U-34), Nearest or Newest | P0 |
| U-08 | Shop page | Photos, logo, timings, open/closed now, map, call and WhatsApp, follower count, Follow button, offers, coupons and items | P0 |
| U-09 | Offer items first | Items on offer listed before other items; filter by category and price; sort by price or discount | P0 |
| U-10 | Guest browsing | Everything above works without login | P0 |
| U-11 | Login at moment of value | Phone (OTP by WhatsApp), email OTP or Continue with Google, asked only on Follow, Like, Get coupon, Order or Post an event; user returns to the same screen. **Ordering, booking an appointment and posting an event need a verified mobile number** (WhatsApp code); an account that logged in by email or Google is asked to verify one first (decided 16 Dec 2026) | P0 |
| U-12 | Follow and unfollow shops | One tap; followed shops listed in the profile | P0 |
| U-13 | Notifications from followed shops | New offer or coupon from a followed shop creates an in-app notification (bell with unread count) and a browser push if allowed; tap opens the offer | P0 |
| U-14 | Claim coupon | One coupon per user per offer; blocked when the limit is reached or the offer expired; claim counted for the shop | P0 |
| U-15 | Coupon wallet | Active, redeemed and expired coupons; each active one shows its code and QR; shows the shop's distance and timings | P0 |
| U-16 | Cart and order | Only from shops whose package includes Delivery; cart from one shop at a time; for an item with sizes the customer picks a size (each size is its own cart line, and the order and the shop's WhatsApp alert show it, e.g. "Tea powder 2 kg"); quantity; home delivery to a saved address inside the shop's delivery distance, during its delivery hours, above its minimum order; note to shop; cash on delivery; the shop calls the account's verified mobile number (U-11) | P0 |
| U-17 | Order tracking | Order list and detail with a status timeline: placed, accepted, preparing, out for delivery, delivered, cancelled or rejected | P0 |
| U-18 | Profile | Name, phone, email, saved locations (Home, Work, …: a map pin plus address, used to browse nearby shops and as delivery addresses), followed shops, notification settings, delete account | P0 |
| U-19 | Share | A Share button on every shop page, offer card and event card opens the phone's share sheet (WhatsApp, Instagram or any app); where the browser has no share sheet (most laptops), WhatsApp and Copy link buttons instead. Works without login. The shared link opens the shop, offer or event page directly and shows a preview with the first photo, title and shop or poster name. Shares are not counted anywhere: Share only hands the link to another app | P0 |
| U-20 | Consent and privacy | Consent at first login; privacy policy; account deletion removes personal data | P0 |
| U-20a | Report a fake or unwanted shop | Report button on every shop page and offer. Reasons: fake shop, shop not at this location, offer or coupon not honoured, banned or wrong items, offensive content, duplicate, other (with a note and optional photo). OTP login required; one report per user per shop every 30 days. The user sees "Thanks, our team will check" and is told the outcome. A report never pauses the shop by itself: every report goes to the managers' reports queue (A-11), and the 3rd different reporter sends the managers an alert. A manager checks the shop and pauses it only if it breaks the rules | P0 |
| U-24 | Creator videos feed | A **Videos** tab shows YouTube Shorts posted by users within the chosen radius (1, 3, 5, 10, 20 or 30 km; above 30 km rejected), nearest first, 20 per page, sort by distance or newest; works without login like browsing. Each card: thumbnail, title, creator name, YouTube channel, place name and distance. Tapping plays the Short inside Adsapp in a 9:16 player (YouTube's privacy-enhanced player, loaded only on tap). A shop page also lists the videos tagged to that shop. Only live videos are shown; changes appear within a minute. With the creator programme the default order becomes Popular by creator points (CR-11), with Nearest and Newest still available | P0 |
| U-25 | Post a video (creators) | Once the creator programme is live, only approved creators (CR-05) and shop owners (S-20) can post; until then it works as written here. Logged-in end users and shop owners (not staff logins) paste a YouTube Shorts link; a video tagged to the owner's own shop is a shop video (S-20) and follows its plan limit, so it can't be used to skip it and pick the video's location (GPS, place search or map pin, anywhere in India; never the creator's home by default); optional tag of a live shop on Adsapp; optional caption (up to 200 characters). The server accepts only YouTube links, takes the video ID, checks with YouTube (oEmbed, no API key) that it is public and embeddable, and stores the ID, title, thumbnail and channel name; it never stores YouTube's HTML. Each YouTube video can be posted once on Adsapp; at most \[5\] posts per user per day. The video is live at once | P0 |
| U-26 | My videos | The creator's list of their posts with status (live, hidden by Adsapp, removed by Adsapp, unavailable on YouTube); edit the caption, location or shop tag; delete. Deleting the account deletes all their videos | P0 |
| U-27 | Report a video | Report button on every video. Reasons: offensive or adult content, spam or misleading, wrong location, not my video (reposted without permission), copyright, other (with a note). OTP login required; one report per user per video. A report never hides the video by itself: every report goes to the managers' video reports queue (A-11a), and the 3rd different reporter sends the managers an alert. A manager checks the video and hides or removes it only if it breaks the rules; reporter and creator are told the outcome | P0 |
| U-29 | Like offers and events | A heart on every offer and event card and page: tap it (or double-tap the photo) to like the post, tap again to unlike. Login needed (U-11); one like per user per post. The like count shows to everyone, guests included; a coupon card shows its offer's likes. Shop owners and staff can't like their own shop's offers, and posters can't like their own events. Likes stay when a post ends; deleting an account removes that user's likes. Rate-limited per user | P0 |
| U-30 | Events feed | An **Events** tab shows live events within the chosen radius (1, 3, 5, 10, 20 or 30 km; above 30 km rejected), ordered by the same score as offers (U-34) but with no Premium boost, 20 per page; works without login. Each event is a photo card like an offer: poster's name (or the tagged shop), place name and distance, date and time, its photos in a 4:5 frame (swipe between up to 3), title, a heart with the like count (U-29) and a Share button (U-19). Tapping opens the event page: all photos, description, date and time, and the place on a map with directions. A shop page also lists the live events tagged to that shop. An event shows from the moment its payment is verified until it ends; changes appear within a minute | P0 |
| U-31 | Post an event (paid) | Logged-in end users and shop owners (not staff) with a verified mobile number (U-11), on any plan, tap **Post an event** and add: title (up to 80 characters), description (up to 1,000 characters), start and end date and time, the place (GPS, place search or map pin, anywhere in India; the place name is shown), 1 to 3 photos (at least one required, `EVENT_IMAGE_REQUIRED`; same photo rules as offers, S-08) and, for owners, an optional tag of their own shop. The event must end at most \[30\] days after it is posted (admin setting, A-09). Before paying, the poster sees a preview and the price (A-09), then pays by Razorpay (UPI or card; one-time payment, GST invoice by email). The event goes live as soon as the payment is verified (signature checked and the payment read back from Razorpay, never trusting the browser); until then it is a draft only the poster sees. If the payment went through but the event can't go live, the payment is refunded automatically | P0 |
| U-32 | My events | The poster's list of events with status (draft — not paid, live, paused by Adsapp, ended, removed by Adsapp) and their GST invoices; edit the title, description and photos (still 1 to 3) of a live event; the date, time and place are fixed once paid; delete an event (no refund). Deleting the account deletes their events; payment records are kept for GST | P0 |
| U-33 | Report an event | Report button on every event. Reasons: offensive or adult content, fake or misleading event, spam, wrong place or date, other (with a note). OTP login required; one report per user per event. A report never hides or removes an event by itself: every report goes to the managers' event reports queue (A-11b), and the 3rd different reporter sends the managers an alert. Only a manager or above pauses or removes an event, after checking it; the reporter and the poster are told the outcome | P0 |
| U-34 | Popular-first order | The offers feed, offer search and the events feed put the most popular nearby posts first, by a score of likes, nearness and freshness, with a ×1.5 boost for offers from shops whose package has priority ranking (Premium by default; section 10, Feed ranking). More likes usually win (10 likes at 2 km comes before 2 likes at 500 m), but a post far away or a month old doesn't stay on top on likes alone. Users can switch to Nearest or Newest (U-07) | P0 |
| U-38 | Places | A place is a PIN code with live shops (India Post's directory gives its locality, district and state; decided 7 Dec 2026, no hand-drawn service areas). Every hour the server rebuilds the places from the live shops' pins: the middle of the shops, how many there are and the radius that covers most of them. Near the user's location the app shows "Popular places near you" (places with at least \[10\] live shops, admin setting, within 30 km, nearest first); users can also search a place by name, district or PIN code. Picking one centres the feed there with that radius; the radius selector (U-03) still works. A shop whose pin is far (over 15 km) from the other shops of its PIN code is flagged for a manager (A-05) and not counted for the place; it still shows in the feeds | P0 |
| U-39 | Save offers and shops | A bookmark on every offer card and page, and a Save button on the shop page. Login needed (U-11). Saved items go to a private list (Profile → Saved, tabs Offers and Shops, newest first, 20 a page). Nobody else sees it: no save count, the shop is never told and saving brings no notifications (Follow, U-12, does that). Only live offer posts (not coupon-only posts) and live shops can be saved; removing always works. Ended offers and paused shops stay in the list, greyed and not linked, until removed. At most 500 saved offers and 500 saved shops (`SAVE_LIMIT_REACHED`). Decided 12 Dec 2026 | P0 |
| U-21 | Online payment for orders | UPI or card at checkout, settled to the shop | P1 |
| U-22 | Ratings and reviews | Only after a redeemed coupon or delivered order | P1 |
| U-23 | Native app | All P0 features in the Android and iOS app | P1 |
| U-28 | Instagram Reels in creator videos | Creators can also paste public Instagram Reel links (checked through Meta's oEmbed, tokenless since June 2026; to be re-tested before building). Reels play inside Instagram's embed card | P1 |

## 7. Functional requirements — shop owner dashboard

The shop owner dashboard is a responsive part of the same web app, laid out for a phone at the counter and a laptop at the desk; in Phase 2 it becomes Shop mode in the mobile app on the same API.

### Shop registration

Shop owners register themselves and go live automatically 1 hour after publishing — there is no admin confirmation. Trust comes from two verified contacts, a complete shop profile, and fast action on user reports.

**Step 1 — Verify the owner (about 1 minute)**

1. Enter the mobile number. Adsapp first checks whether it is already registered: if it is, the owner sees "This number already has a shop on Adsapp" with **Log in instead**, and no OTP is sent. If not, the OTP is sent on WhatsApp and the owner types the 6 digits.
2. Verify the email: enter the email address and type the 6-digit email OTP. Shop accounts do not use Continue with Google. The same check runs first: an email that is already registered shows **Log in instead**.

Both the phone and the email must be verified before the shop form opens. In the MVP each phone number and each email can own one shop.

**Step 2 — Shop details wizard (4–6 minutes, progress bar, saved after every step)**

1. **Basics:** shop name, category picked from icons, short description, logo (optional). No registration documents (GSTIN, FSSAI) are collected.
2. **Location:** a "Use my location" button drops the pin from the phone's GPS, or the owner searches for the place; the owner drags to adjust, and the address fills in automatically. The owner also types the address and the 6-digit PIN code, which must be a real India Post PIN code; it makes the shop part of that place (U-38). The pin can be anywhere in India: there are no service areas to join.
3. **Photos (optional):** the owner may add a shop-front photo ("Take a photo of your shop front with the name board visible"; on a phone the camera opens directly), a banner image for the top of the shop page and up to \[N\] more photos. None of them is required: the step can be skipped, the shop can be published without photos, and photos can be added later from the shop profile. Without photos the app shows the category's placeholder image.
4. **Timings and contact:** opening hours per day (default 9 AM–9 PM), weekly holiday, WhatsApp number prefilled from the verified phone, optional landline.
5. **Delivery (later, not in the wizard):** home delivery settings appear in Shop profile only while the shop's package includes Delivery (see section 4).
6. **Preview and publish:** the shop page exactly as end users will see it; accept the shop terms; tap **Publish my shop**.

Tapping **Publish my shop** starts a 1-hour wait; when it ends, the shop goes live automatically, with no admin confirmation. During the wait the owner sees "Your shop goes live at \[time\]" with a countdown and can keep adding items, offers and coupons, which all go live together with the shop. Edits during the wait do not restart the timer. When the hour is up the owner gets: "Your shop is live! Share it on WhatsApp."

**Shop status**

| Status shown to the owner | Meaning | What the owner can do | Visible to end users |
| --- | --- | --- | --- |
| Setting up | Verification or wizard not finished | Continue where they stopped | No |
| Going live | Published; waiting out the 1-hour timer | See the countdown; add items, offers and coupons | No |
| Live | Published by the owner | Everything the package allows | Yes |
| Paused | Paused by a manager, for example after checking user reports | See the reason; fix it or contact support | No |
| Suspended | Fraud or banned items | Contact support to appeal | No |

**Safety after going live**

- End users can report a shop or an offer. Reports never pause a shop by themselves: they go to the managers' queue, the 3rd different reporter sends the managers an alert, and a manager checks the shop and pauses it if it breaks the rules.
- Managers see a **New shops** list (last 7 days) with the shop-front photo (if added), map pin for spot checks, with shops still waiting to go live at the top, so an obviously fake shop can be paused before anyone sees it, and can pause, suspend or restore any shop with a reason.
- Changes to the shop name, location or category apply at once and show up in the managers' New shops list.
- Shops signed up by the company's field team use the same form, filled in by the field executive with the owner's phone and email OTPs.

**Messages to the owner** — by email and in-app

- Live: "Your shop \[name\] is live on Adsapp! Add your first offer."
- Paused or suspended: "\[Reason\]. Contact support if you think this is a mistake."

### Dashboard areas

| Area | What the owner sees and does |
| --- | --- |
| Home | Today's orders, coupons redeemed today, new followers, shop status and plan, quick links |
| Orders | New orders with sound alert, order history, filters by status and date, order detail with timeline |
| Redeem | Camera QR scanner and code entry, last 20 redemptions |
| Offers & coupons | Create offers with 1 to 3 photos; schedule, pause and end them; attach coupons; see likes, claims and redemptions per offer |
| Items | Store catalogue: items in stock, offer items, prices, photos, availability |
| Insights | Charts of followers, visitors, likes, coupon clicks, item clicks and buyers |
| Shop profile | Details, photos, timings, delivery settings (packages with Delivery) |
| Plan & billing | Current plan, limits used, upgrade, invoices, banner slot purchase |
| Reel requests (Phase 2) | Post requests for ad reels that nearby creators see; views and contact taps per request (section 9a, CR-12) |
| Help | Raise and track support tickets |

### Requirements

| ID | Requirement | Acceptance criteria | Priority |
| --- | --- | --- | --- |
| S-01 | Owner sign-up | Phone OTP required, plus the email verified by email OTP (no Google sign-in for shop accounts); one phone and one email per shop in the MVP; an already-registered phone or email is caught before any OTP is sent, with Log in instead | P0 |
| S-02 | Shop registration | Name, category, address with PIN code, map pin, timings, contact, and optionally a shop-front photo, banner image and up to \[N\] more photos, collected through the shop details wizard (delivery settings come later, with a package that includes Delivery); the shop goes live automatically 1 hour after the owner taps Publish (Shop registration, above) | P0 |
| S-03 | Shop status | One status card: setting up, going live (with countdown), live, paused, suspended | P0 |
| S-04 | Package and payment | One of the packages in section 4 through a Razorpay subscription; switching takes effect when paid; GST invoice by email; auto-renewal; downgrade after a \[N\]-day grace period | P0 |
| S-05 | Package limits | Publishing beyond the package's live offer posts (defaults: 5 posts 5, Basic 10, Premium 80), or adding coupons or banners beyond the package, is blocked on the server with an upgrade prompt. Every limit is the one the super admin set on the shop's package (A-09). Drafts don't count; store items are not limited by the package | P0 |
| S-24 | Area banners (Premium) | Only shops on a **Premium** package add banners, up to the package's banner limit (admin-set, default 3; other packages have none). A banner is a 1600 × 600 image shown at the top of the feed for people within \[10\] km of the shop (admin setting), optionally opening one of the shop's current offers (it must end by the offer's end), for up to 30 days. A new or edited banner goes live without review (decided 18 Dec 2026) and shows from its start date; Adsapp can still pause or remove it (A-11c). The owner (not staff) sees each banner's state (scheduled, showing, paused or removed with the reason, ended) and can end one at any time, which frees its slot. Live and paused banners that haven't ended use a slot. When the shop leaves Premium its banners stop showing and come back on Premium again | P0 |
| S-25 | WhatsApp order alerts (decided 6 Dec 2026) | When a customer orders, the shop gets a WhatsApp message from Adsapp's WhatsApp Business number with the order number, customer name and phone, address, items, total and note, and an **Open order** button. The owner sets the number that gets alerts (checked with a code sent to it on WhatsApp) and switches alerts on or off. One message = one credit: packages with Delivery include a monthly number (admin-set per package, default 100; unused ones lapse at the end of the India month), and the owner (not staff) buys more in packs (admin-set sizes and prices, Razorpay one-time payment, GST invoice; bought credits never expire). Package credits are used first. With no credits the order still goes through (push and the dashboard as always) and the owner is told to recharge (also at 20 left). A message WhatsApp can't deliver gives its credit back. Customers' order updates are not paid messages | P0 |
| S-06 | Items | Only for shops that take orders (a package with Delivery, paid, and delivery switched on). Add, edit, hide; name, photo, category, price, optional offer price, in stock on/off; bulk add by CSV. **Sizes (decided 14 Dec 2026):** an item can have up to 10 sizes or quantities (e.g. tea powder 2 kg / 4 kg / 5 kg / 6 kg; "500 ml"; "XL"), each with its own price, optional offer price and in stock on/off; the item then shows "from ₹X" (its cheapest size), and sizes don't count against the package's item limit. **Two attributes (decided 16 Dec 2026):** the owner names up to 2 attributes (e.g. Size and Flavour) and lists the combinations they sell (up to 30), each with its own price, offer price and stock, e.g. "1 kg · Chocolate"; the customer picks a value for each. CSV bulk add makes single-price items. When the shop stops taking orders, items are kept but hidden and read-only | P0 |
| S-07 | Offer items listed first | Items with an offer price are flagged and appear first on the shop page and in item filters | P0 |
| S-08 | Offers | Title, photos (1 to 3), discount type (% / flat / buy-X-get-Y / free item), terms, valid from–to, linked items (optional; only for shops that take orders, others name the items in the text); auto-expiry. **At least one photo is required:** on create and on every edit the server refuses an offer with no photo (`OFFER_IMAGE_REQUIRED`) or with more than 3, so the last photo can't be removed. Photos are JPG, PNG or WebP, uploaded straight to Spaces (on a phone the camera or gallery opens); the owner can reorder them, and the first is the cover in the feed and in shared links. **Post length and clean-up (decided 14 Dec 2026):** a post (offer or coupon-only) runs at most 90 days from its start (A-09 setting). 7 days after it ends (A-09 setting) — its end date passed, or the owner ended it, or a manager removed it — its photos, terms, linked items, likes and saves are deleted to save storage; until then the owner sees "Photos deleted on …" and can change the dates to run it again. After that the post is gone from the owner's list; only its title, dates and numbers stay in Insights (S-15). Claimed coupons are not affected | P0 |
| S-09 | Coupons for offers | Turn on coupons for an offer; total limit, per-user limit (default 1), expiry; terms locked once the first coupon is claimed (discount, terms, dates and expiry fixed; the limit can only be raised); ending the offer or switching the coupon off stops new claims, and coupons already claimed stay valid until they expire | P0 |
| S-10 | Notify followers | Publishing an offer or coupon notifies all followers automatically; max \[N\] follower notifications per shop per day | P0 |
| S-11 | Receive orders | With a package that includes Delivery: new-order alert (sound + browser push); accept or reject with a reason; set preparing, out for delivery, delivered, cancelled | P0 |
| S-12 | Order history and timeline | List with filters (status, date); detail shows items, customer name and phone, address, notes, total, payment method and a timestamped status timeline | P0 |
| S-13 | Redeem space | Scan QR with the device camera or type the code; shows offer, user's first name and validity; one tap confirms; a second scan fails with "already redeemed" | P0 |
| S-14 | Insights charts | Daily line charts for followers, visitors (unique shop page views), likes, coupon clicks, item clicks and buyers; ranges 7, 30, 90 days; totals and change vs previous period | P0 |
| S-15 | Per-offer stats | Views, likes, coupon clicks, claims, redemptions, orders per offer, and total views since publishing; a post whose photos were deleted after it ended (S-08) keeps its numbers and shows "Post deleted" | P0 |
| S-16 | Support tickets | Raise a ticket and see replies | P0 |
| S-17 | Banner slot purchase | Choose area and dates, pay, banner goes to admin review | P1 |
| S-18 | Staff logins | The owner is the shop admin and adds staff logins within the package's staff limit (admin-set per package; defaults in section 4). Staff log in with a login ID and password the owner creates (no phone or email; they set their own password at first login) and can manage items, offers and coupons, handle orders and redeem coupons; they cannot change the shop profile, plan or payments, see insights, or manage staff. Removing a staff member ends their access at once. If the shop's package allows fewer staff than it has (a downgrade, Free, or the admin lowers the package's limit), the staff login is paused, not deleted, and comes back automatically when the shop renews or upgrades | P0 |
| S-19 | AI Offer Creative Studio | Section 9 | P1 |
| S-20 | Shop videos | The owner (not staff) adds a YouTube Shorts link in the dashboard to show on the shop page and in the Videos feed. Adsapp never stores or hosts the video file; shops cannot upload videos. The video is tagged to the shop and placed at the shop's map pin; the same checks, reports and moderation as creator videos (U-25, U-27, A-11a). Package limit (admin-set; defaults Free 0, 5 posts 1, Basic 3, Premium 10) live shop videos (`PLAN_LIMIT_REACHED { resource: 'shop_video' }`); the owner can hide or delete a video any time. Shop videos don't need creator approval and have no creator code, so with the creator programme they rank with 0 points (CR-11) | P0 |

"Buyers" counts unique users who placed a delivered order or redeemed a coupon at the shop in the period.

## 8. Functional requirements — admin panel

The company runs the platform from one admin panel with four roles — super admin, admin, manager and support — whose rights are set out in the privilege matrix in section 3. Every action is written to the activity log.

| ID | Requirement | Acceptance criteria | Priority |
| --- | --- | --- | --- |
| A-01 | Admin login | Email + password plus OTP; role checked on every request; idle logout after 1 hour (changed from 30 minutes, 16 Dec 2026); IP and device logged | P0 |
| A-02 | Admin accounts and roles | One super admin, created only by the server script (create, reset password, hand over). In the panel each role invites, edits, disables and re-enables only the roles below it: super admin → admins, managers, support; admin → managers, support; manager → support. Invitees set their own password from a one-time email link (48 hours); a reset link works the same way. No one can act on themselves, a peer or anyone above them; disabling logs the person out at once; every change is in the activity log | P0 |
| A-03 | Overview dashboard | New shops, paused shops, active subscriptions, revenue this month, orders and coupons today, open tickets | P0 |
| A-04 | New shop monitoring | Shops waiting to go live (at the top) and shops that went live in the last 7 days, with shop-front photo (if added) and map pin; pause, suspend or restore with a reason; owner notified by email and in-app | P0 |
| A-05 | Shops directory | Search and filter by PIN code, district, state, category, plan, status, and "PIN code doesn't match the pin" (a shop far from the other shops of its PIN code); open a shop's profile, offers, items, orders and stats | P0 |
| A-06 | Subscriptions | Every subscription with shop, plan, status (active, past due, cancelled, expired), start, next renewal and amount; "expiring in 7 days" and "payment failed" views; super admin can extend or cancel | P0 |
| A-07 | Payments | Every Razorpay payment with date, shop, type (plan, banner or event), amount, GST, method, status (paid, failed, refunded), Razorpay ID and invoice; super admin issues refunds | P0 |
| A-08 | Revenue reports | By day, month, plan, district and state (from the shop's PIN code); CSV export | P0 |
| A-09 | Packages and limits | Every price and limit is edited here, per package, nothing is fixed in code: for each of the packages in section 4 its name, monthly price, max live offer posts, coupons, banner slots, staff logins, shop videos, flags (priority ranking, follower notifications, all insights), on sale or not, and display order; the plan levels' display names; the extra banner slot price, the event post price, the most days an event can stay up, and the feed ranking settings (5 km, 7 days, ×1.5; section 10, Feed ranking). Only the super admin can change; admin, manager and support can view. Every change is written to the activity log with the old and new values. A change applies at once to every shop on that package. Lowering a limit never deletes anything: existing items stay, but new ones are blocked; a lower staff limit pauses the newest staff logins. A new price applies to new subscriptions and renewals; paying shops keep their price until they renew or switch (a changed price creates a new Razorpay plan). Free keeps price 0, stays on sale, and has 0 offers, coupons and banners. A public read-only packages list (with every limit) feeds the upgrade screen. Built together with billing (S-04) | P0 |
| A-10 | Categories | Add, edit, activate or deactivate. There are no cities or areas to manage: places come from India Post's PIN code directory, loaded once and refreshed when India Post updates it | P0 |
| A-11 | Moderation | Reports queue grouped by shop with reasons, count and reporters, most-reported shops first (the 3rd reporter alerts the managers; a shop is never paused automatically); actions: dismiss, warn the owner, remove content, pause or suspend the shop, restore; reporter and owner notified; users who file repeated false reports lose the report option | P0 |
| A-11a | Video moderation | Reports queue for creator videos, most-reported first; a reported video stays live until a manager decides (the 3rd reporter alerts the managers). Play the video, see location, shop tag, reasons and reporters; actions: dismiss (video stays live), hide (until a manager restores it), remove, correct the location or shop tag, block the creator from posting; creator and reporters notified. Illegal content is removed within the time the IT Rules require | P0 |
| A-11b | Event moderation | Event reports queue, most-reported first; a reported event stays live until a manager decides (the 3rd reporter alerts the managers). See the event's photos, text, place, date, poster, reasons and reporters; actions: dismiss (event stays live), pause (hidden until a manager restores it; the end date doesn't move and there is no refund), remove the event (no refund), block the poster from posting events; poster and reporters notified. Managers and above can also remove an event with no report; support can only request it (section 3). Illegal content is removed within the time the IT Rules require | P0 |
| A-11c | Banner moderation | Banners go live without review (decided 18 Dec 2026). List of live banners, newest first, with the image, shop, package, dates and linked offer; other statuses too. Managers and above pause, restore or remove a banner (with a reason, except to restore); support only views. Every action is logged and the owner is told | P0 |
| A-12 | Users | Search end users and owners; see their orders, coupons and follows; block; delete on request | P0 |
| A-13 | Order and coupon look-up | By order ID, coupon code or phone number, with full timeline | P0 |
| A-14 | Support tickets | From users and shops; assign to staff; open, in progress, resolved; internal notes | P0 |
| A-15 | Approval requests | Refunds and removals requested by managers or support wait in a super admin queue | P0 |
| A-16 | Activity log | Who, what, when, before and after values; filters; kept 1 year | P0 |
| A-17 | Banner slot management | Slots per area, prices, booking calendar, banner review | P1 |
| A-18 | Bulk add shops | CSV import for the field team | P1 |
| A-19 | AI Studio settings and review queue | Section 9 | P1 |
| A-20 | Creator programme: applications, creators, codes, coin settings, reel request moderation | Section 9a (CR-15 – CR-18) | P1 |

## 9. AI Offer Creative Studio (Phase 2 — Premium, paid by credits)

Premium shops generate ready-to-post offer images by spending credits; Adsapp makes money on every image and shops get better-looking offers, which should lift claim rates. The Studio is new scope beyond proposal PR-2026-002 and is quoted as an add-on.

### Key design decision: AI makes the picture, Adsapp writes the words

Image models often misspell text, invent prices and cannot reliably render Malayalam. So the AI generates only the visual (background, scene, styled product shot), and Adsapp lays the offer text on top using its own templates: title, discount, price, validity, shop name, logo and an optional QR. This keeps every price and date exactly as the shop entered it, lets owners fix text without spending another credit, and makes Malayalam text possible later with no change to the AI.

### Who can use it

- Shops on the Premium plan with status live.
- Basic shops see the Studio with a lock and an "Upgrade to Premium" prompt.
- Admin can turn the Studio off globally or for one shop.

### Formats

| Format | Size (px) | Used for |
| --- | --- | --- |
| Offer poster | 1080 × 1350 (4:5) | An offer's photo in the Adsapp feed (S-08), Instagram feed |
| Square post | 1080 × 1080 | WhatsApp, Facebook, Instagram |
| Story / status | 1080 × 1920 (9:16) | WhatsApp status, Instagram story |
| Area banner | 1600 × 600 | Premium banner slot on the Adsapp home feed |

### Requirements

| ID | Requirement | Acceptance criteria | Priority |
| --- | --- | --- | --- |
| AI-01 | Start from an offer or blank | "Create with AI" on an offer pre-fills its details; a blank start asks for a headline and discount | P1 |
| AI-02 | Guided input | Format, style (festive, minimal, bold sale, premium, food close-up, fashion), colour mood, festival theme (Onam, Vishu, Diwali, Christmas, Eid, none), optional description of up to 300 characters | P1 |
| AI-03 | Product photo (optional) | Upload a product photo; AI places it in a styled scene or cleans the background; JPG/PNG up to 10 MB | P1 |
| AI-04 | Variations | 1, 2 or 4 variations per request; cost shown as credits before confirming | P1 |
| AI-05 | Credit check and hold | Credits are held at submit, charged on success, released on failure or a safety block | P1 |
| AI-06 | Background generation | Jobs run in a queue; status shows queued → generating → ready; owner can leave and get a notification | P1 |
| AI-07 | Text layer editor | Edit headline, discount, price, validity, shop name, logo position and QR on/off; colours follow the template; no credit used | P1 |
| AI-08 | Regenerate | Re-run with the same or edited settings; costs credits again | P1 |
| AI-09 | Save to media library | Final image saved as JPG/WebP with an "AI-generated" tag in its metadata | P1 |
| AI-10 | Use the image | Add to an offer's photos (at most 3), submit as banner (goes to admin review), download, or share to WhatsApp | P1 |
| AI-11 | Credit wallet | Balance split into monthly and purchased credits with expiry dates; full history of grants, purchases, spends and refunds | P1 |
| AI-12 | Buy credit pack | Razorpay one-time payment; credits added only after payment signature is verified; GST invoice emailed | P1 |
| AI-13 | Low-credit alert | Notify at \[N\] credits left and at zero | P1 |
| AI-14 | Daily cap | Maximum \[N\] generations per shop per day (default 40) to limit abuse and cost spikes | P1 |
| AI-15 | Report a result | Owner can report a bad or wrong image; credits refunded if admin agrees | P1 |
| AI-16 | Malayalam text layer | Malayalam headline and terms in the text layer | P2 (with Malayalam add-on) |

### Safety and content rules

- The prompt Adsapp sends is built by the server from the owner's choices; the owner's free text is checked against a blocklist before it is added.
- No real people's faces from uploads, no celebrities, no other brands' logos or characters, no adult, violent, political or religious-hate content, no alcohol or tobacco offers unless allowed by admin for that category.
- The provider's own safety filter result is respected; a blocked request refunds credits and shows a plain reason.
- Every result passes an automatic image safety check; anything flagged waits in the admin review queue and cannot be published until approved.
- Images made in the Studio carry a visible "AI-generated image" tag in the customer app and a metadata label in the file, in line with India's IT Rules on synthetically generated content (exact requirement to be confirmed by the company's legal advisor).
- The shop is responsible for the offer being genuine; the Studio's terms say so at first use.

### Cost controls

- The AI provider is called only from the backend; API keys never reach the app.
- Monthly spend alert and hard cap set by admin; above the cap the Studio pauses and shows "Try again later".
- Images are stored in DigitalOcean Spaces; unsaved variations are deleted after 7 days.
- Each job logs provider, model, cost and time taken so the company can see margin per credit.

### Edge cases

- Provider down or timing out after 90 s: job fails, credits released, owner can retry.
- Owner downgrades mid-job: the job finishes; new jobs are blocked.
- Payment succeeds but the webhook is late: credits appear as "pending" and are added when the signature is verified.
- Two jobs submitted at once with too few credits: the server holds credits atomically, so the second job is refused.

## 9a. Creator programme (Phase 2 — new in v1.3)

Local YouTube creators bring their viewers to Adsapp. A manager approves each creator after checking their subscriber count, and only creators post reels. Each creator gets a code when they are approved and shares it in their videos: a new user who signs up on Adsapp with it gets 10 coins (10 coins = ₹1), and the more users join with a creator's code, the higher that creator's reels show nearby. Shops can also post requests for ad reels that only nearby creators see; the shop and the creator agree everything between themselves, outside Adsapp. The programme is new scope beyond proposal PR-2026-002.

### How it works

**Become a creator**

1. A logged-in end user taps **Become a creator** in their profile.
2. They add their YouTube channel link, their subscriber count, 1 to 3 screenshots of their YouTube Studio dashboard showing that count, their home PIN code, up to 3 categories they make videos about, and a short bio. Adsapp shows a verification code (for example `ADSAPP-7KQ2`) for them to paste into the channel's description until the application is decided.
3. A manager opens the application, compares the screenshots with the channel's public page (the subscriber count, and the verification code in the description), and approves it or rejects it with a reason.
4. On approval the user becomes a creator and gets their creator code, for example `ADHI-25-W` (CR-06): a **Creator dashboard** appears in their profile, and they are told by in-app notification and email. They can then remove the verification code from the channel.

**Post reels and share a code**

1. In the creator dashboard the creator pastes a YouTube Shorts link from their own approved channel; the rest is as in U-25.
2. They say their creator code (for example `ADHI-25-W`) in the video, or put the code or their sign-up link `adsapp.in/c/ADHI-25-W` in the video's description.
3. A viewer who is new to Adsapp signs up and types the code in the **Creator code** box on the sign-up screen (the link fills it in). 10 coins (worth ₹1) are added to their wallet once the account has a verified phone number: at once if they sign up with their phone; if they sign up with email or Google, the account works as usual, the screen says "Add your phone number to get your 10 coins", and the coins come when they verify a phone. Each account can use one creator code, once.
4. Every new user who joins with a creator's code adds a point to that creator. The more points, the higher the creator's reels show to people near the reel's place (Reel ranking, below).

**A shop asks for a reel**

1. A shop owner posts a **reel request** from the dashboard: what they want (for example "a 30-second reel of our new biryani"), what they offer the creator (optional, for example "₹2,000" or "dinner for two"), up to 3 photos and an end date.
2. Approved creators near the shop see it in their creator dashboard, nearest first. Nobody else sees it.
3. A creator who is interested taps **Call** or **WhatsApp**, which use the shop's public numbers. The shop and the creator agree the work, the price and the payment between themselves. Adsapp takes no part in the deal: no chat, no applications, no payment and no commission.
4. When the reel is out, the creator posts it on Adsapp tagged to the shop and ticks **Paid partnership** if they were paid or given anything for it.

### Rules at a glance

- **Creator is an approval, not a separate account.** The user keeps their end-user login and everything an end user can do. Shop owners, staff and admin accounts can't apply in this release (open question, section 15); shops post their own videos with S-20.
- **Minimum to apply:** \[1,000\] YouTube subscribers (setting). Instagram followers count only once Instagram Reels are supported (U-28).
- **Only creators post reels.** When the programme goes live, users who aren't creators can no longer post new videos; videos they posted before stay live with 0 points, and they can apply to become creators. Shop videos (S-20) don't change.
- **Points** are the number of new users who joined with the creator's code and got their coins in the last \[30\] days (setting). Points only rank reels; they are not coins and can't be spent.
- **Coins:** a new user who signs up with a creator code gets \[10\] coins, and **10 coins are worth ₹1** (both are settings only the super admin changes). What users can spend coins on is decided later (CR-10). Coins can be used only inside Adsapp: they can't be bought, sold, transferred or cashed out.
- **One code per new account.** A creator code works only for a new end-user account, once: at sign-up, or within \[7\] days after it (setting). Accounts that already exist, shop owners, staff and admins can't use one, so a creator can't use their own code or another creator's.

### Requirements

| ID | Requirement | Acceptance criteria | Priority |
| --- | --- | --- | --- |
| CR-01 | Apply to be a creator | Logged-in end users only (not shop owners, staff or admins); one open application at a time. The form asks for the YouTube channel link (`youtube.com/@handle`; the server keeps the handle), the subscriber count, 1 to 3 screenshots of the YouTube Studio dashboard (JPG, PNG or WebP, uploaded straight to a private folder in Spaces, never public), the home PIN code (a real India Post PIN code; the creator is ranked within its district), 1 to 3 categories, a bio of up to 300 characters, and consent to the creator terms. A count below the minimum (setting) is refused (`CREATOR_MIN_SUBSCRIBERS`). The applicant sees the status (pending, approved, or rejected with the reason) and can withdraw a pending application. After a rejection they can apply again after \[30\] days (`CREATOR_REAPPLY_WAIT`); a user blocked from the programme can't apply (`CREATOR_BLOCKED`) | P1 |
| CR-02 | Channel ownership check | Each application gets a verification code (for example `ADSAPP-7KQ2`) that the applicant pastes into the channel's description; the manager checks it on the channel's public page before approving. A channel can belong to only one creator (`CHANNEL_ALREADY_CREATOR`). If the creator later changes their handle, they ask support, and a manager updates it after the same check | P1 |
| CR-03 | Creator dashboard | Shown only to approved creators: **My reels** (post, edit, delete; statuses as in U-26), **My code** (CR-06), **Points** (current points, and a daily chart of sign-ups with the code over 7, 30 or 90 days), **Reel requests** (CR-13) and **Creator profile** (bio, home PIN code, categories; the channel changes only through support, CR-02) | P1 |
| CR-04 | Creator on reel cards | Every reel card and page shows the creator's name, their YouTube channel and a **Creator** badge; a reel marked Paid partnership shows a "Paid partnership" label with the tagged shop's name. Tapping the creator's name opens their creator page: bio, categories and live reels, nearest first | P1 |
| CR-05 | Post reels (creators only) | As U-25 (YouTube Shorts link, checked with YouTube, a place anywhere in India, optional tag of a live shop, caption up to 200 characters, each video once, at most \[5\] posts a day), plus: only approved creators can post (`CREATOR_REQUIRED`); the video must come from the creator's approved channel — the channel in YouTube's oEmbed answer must match the approved handle (`VIDEO_NOT_FROM_CHANNEL`; to be tested before building, with the YouTube Data API as the fallback); and a **Paid partnership** tick, which the creator terms require whenever the creator was paid or given anything for the reel | P1 |
| CR-06 | Creator code, made on approval | When a manager approves a creator, Adsapp makes the creator's code at once: **name – random number – day letter**, for example `ADHI-25-W`. Name: the first word of the creator's name, letters A–Z only, 3 to 8 letters (if the name has fewer than 3 such letters, the channel handle is used). Number: a random 2-digit number (10–99) that makes the code unique; when every number is taken for that name and letter, a 3-digit one. Day letter: the first letter of the weekday of the approval in India time (M, T, W, T, F, S, S). The manager sees the code before approving and can change the name part, for example to fix a spelling or remove a word that isn't allowed. One code per creator; the creator can't change it. **My code** shows the code with a Copy button, the sign-up link `adsapp.in/c/<code>` with a Share button, and the sign-ups today and in total. A manager can replace a leaked or abused code with a new number; the old code stops working at once (`CODE_INVALID`) | P1 |
| CR-07 | Sign up with a creator code | When someone creates an account, the login sheet (U-11) shows an optional **Creator code** box; the link `adsapp.in/c/<code>` opens Adsapp with the box filled in and the creator's name shown. A user who skipped it can still enter a code from their profile within \[7\] days of creating the account (setting). Upper or lower case, spaces and hyphens don't matter (`adhi25w` works). The \[10\] coins (setting) are added only once the account has a phone number verified by SMS OTP. A phone sign-up gets them at once. An email or Google sign-up works as usual, but the screen says "Add your phone number to get your 10 coins" (also on the Coins page and the profile, with a button to add the phone, U-18); the code stays saved, and the coins and the creator's point are added when the phone is verified. The user sees "You got 10 coins from ADHI". The number of coins is read from the settings when they are added; a later change never alters coins already given | P1 |
| CR-08 | Sign-up code rules | Only a new end-user account can use a code: once, within the \[7\] days (`CODE_WINDOW_CLOSED`); shop owner, staff and admin accounts can't (`FORBIDDEN`). Refused: an unknown, switched-off or replaced code, or the code of a revoked creator (`CODE_INVALID`); a second code on the same account (`CODE_ALREADY_USED`). 10 wrong codes in an hour lock code entry for the rest of that hour (`CODE_ENTRY_LOCKED { retryAfter }`). Each phone number gets the bonus only once, even after the account is deleted and made again (`CODE_ALREADY_USED`). A code saved on an account with no verified phone gives no coins and no point until the phone is verified; if that phone has already had a bonus on another account, the saved code gives nothing and the user is told | P1 |
| CR-09 | Coins wallet | A **Coins** page in the profile: the balance and what it is worth (10 coins = ₹1, setting), and every change to it (sign-up bonus from a creator's code; taken back by Adsapp, with the reason; spent, once CR-10 exists). It says plainly that coins can be used only inside Adsapp, can't be transferred or cashed out, and that ways to use them are coming soon. The balance never goes below 0. Deleting the account deletes the coins | P1 |
| CR-10 | Spend coins | What users can spend coins on (at 10 coins = ₹1), whether coins expire, and who pays for what they buy are decided later; this PRD is updated before it is built | P2 |
| CR-11 | Reels ordered by points | The Videos tab (U-24) defaults to **Popular**: reels inside the radius ordered by the score in Reel ranking, below (creator points, nearness and freshness). At most \[2\] reels from the same creator in each page of 20, so one big creator can't fill the feed. Revoked creators' reels are not shown. Nearest and Newest stay available. Points are recounted every 15 minutes, so new sign-ups move reels within about 15 minutes | P1 |
| CR-12 | Post a reel request | The owner (not staff) of a live shop on any plan posts a request: title (up to 80 characters), what the shop wants (up to 1,000), what it offers the creator (optional, up to 200; free text that Adsapp doesn't check or handle), 0 to 3 photos (same photo rules as offers, S-08), the categories of creators wanted (optional), and an end date at most \[30\] days away (setting). At most \[3\] open requests per shop (setting) (`REEL_REQUEST_LIMIT`). The owner can edit, close or delete a request, and it closes by itself at the end date. The dashboard shows views and Call / WhatsApp taps for each request. Posting is free | P1 |
| CR-13 | Reel requests for creators | A **Reel requests** tab in the creator dashboard lists open requests from live shops within the radius the creator chooses (1, 3, 5, 10, 20 or 30 km, from their current location or a place), nearest first, with no likes or points; filter by category. Each shows the shop's name, logo, category and distance, the request, the offer, its photos and end date, **Call** and **WhatsApp** buttons with the shop's public numbers, and a link to the shop page. Only approved creators can see requests: they appear in no public feed, search or shared link. A note says the deal is between the shop and the creator and Adsapp is not part of it | P1 |
| CR-14 | Report a reel request | Creators can report a request (fake or misleading, spam, unsafe or illegal work, other with a note); one report per creator per request. As with other reports, a report never removes anything by itself: it goes to the managers' queue, the 3rd different reporter alerts the managers, and a manager can dismiss it, remove the request or pause the shop (A-11) | P1 |
| CR-15 | Creator applications (admin) | Managers and above. A queue of pending applications, oldest first, showing the channel link, the claimed subscriber count, the screenshots (opened through short-lived signed links), the verification code and the home PIN code. Approve, or reject with a reason the applicant sees; the applicant is told by in-app notification and email. Screenshots are deleted \[30\] days after the decision; the decision and who made it stay in the activity log | P1 |
| CR-16 | Creators directory (admin) | Managers and above: every creator with channel, approval date, code, points, sign-ups over 7 and 30 days, and live reels. Actions, each with a reason and written to the activity log: revoke creator status (the code stops working at once, reels leave the feed, no new posts; coins already given stay with users unless voided, CR-17), block from the programme (can't apply again), switch off the code or replace it with a new number, restore. The creator is told | P1 |
| CR-17 | Code abuse controls (admin) | Managers are alerted when a code gets more than \[50\] sign-ups in a day, or more than \[5\]× its daily average over 30 days. Look up the sign-ups with a code: time, account, how it signed up (phone, email or Google) and the network (IP address) it signed up from. Managers are also alerted when more than \[5\] code sign-ups in a day come from one network; this only alerts and never blocks, because many mobile users share one network address. Void chosen sign-ups, or all of a code's sign-ups in a period: the coins are taken back from each account (never below 0), points are recounted and the accounts are told; written to the activity log. The admin overview (A-03) shows the coins users hold and what they are worth in rupees | P1 |
| CR-18 | Creator programme settings (admin) | Super admin only, in the settings (A-09), each change written to the activity log with the old and new values: minimum subscribers, coins per code sign-up (10), coin value (10 coins = ₹1), days after sign-up a code can still be entered (7), points window (30 days), reel ranking distance and freshness (5 km, 7 days), most reels per creator per page (2), and the most open reel requests per shop and the most days one stays up. A change to the coin value applies to every coin, including coins users already hold | P1 |

### Reel ranking

With the programme live, the Videos tab orders reels like the offers feed (section 10, Feed ranking), with the creator's points in place of likes and no Premium boost.

**score = (points + 1) × nearness × freshness**

| Part | Formula | Effect |
| --- | --- | --- |
| Points | creator's points + 1 | The more new users joined with the creator's code in the last 30 days, the higher; the +1 lets reels with 0 points (new creators, shop videos) still rank |
| Nearness | 1 ÷ (1 + km ÷ 5) | As for offers: 1 next to the user, 0.63 at 3 km, 0.5 at 5 km, 0.14 at 30 km. Distance is from the user to the reel's place |
| Freshness | 1 ÷ (1 + days ÷ 7) | As for offers: 1 on the day it is posted, 0.5 after a week, 0.1 after two months |

Example, all reels seen at the same moment:

| Reel | Creator points | Distance | Age | Score | Order |
| --- | --- | --- | --- | --- | --- |
| A | 120 | 3 km | 2 days | 121 × 0.63 × 0.78 = 59.5 | 1st |
| C | 300 | 25 km | 1 day | 301 × 0.17 × 0.88 = 45.0 | 2nd |
| B | 10 | 500 m | today | 11 × 0.91 × 1 = 10.0 | 3rd |
| A2 (creator A's older reel) | 120 | 3 km | 60 days | 121 × 0.63 × 0.10 = 7.6 | 4th |
| S (shop video, S-20) | 0 | 1 km | today | 1 × 0.83 × 1 = 0.8 | 5th |

- Points belong to the creator, so all of a creator's reels share them; freshness stops a creator's old reels from staying on top (A2).
- Points can run into the hundreds, so a creator with many sign-ups comes before one with few even from much farther away (C before B). The 30-day window and the 2-reels-per-page cap stop one creator from holding the top for good.
- Equal scores: nearer first, then newer. The ranked list is cached for 60 seconds like the other feeds. The distance, freshness and cap are settings (CR-18).

### Data

| Table | Key fields | Notes |
| --- | --- | --- |
| CreatorApplication | user\_id, channel\_handle, channel\_url, claimed\_subscribers, screenshots (1–3 private Spaces keys), verification\_code, home\_pincode, category\_ids, bio, status (pending, approved, rejected, withdrawn), reject\_reason, reviewed\_by, reviewed\_at, created\_at | One pending application per user; screenshots deleted 30 days after the decision |
| CreatorProfile | user\_id (one per user), channel\_handle (unique), channel\_url, bio, home\_pincode, home location (point), category\_ids, status (active, revoked, blocked), approved\_by, approved\_at, points, points\_counted\_at | Points recounted by a job every 15 minutes |
| CreatorCode | creator\_id, code (unique, ignoring case and hyphens), name\_part, number, day\_letter, status (active, off, replaced), signup\_count, created\_at | One active code per creator, made when the creator is approved |
| CodeSignup | code\_id, creator\_id, user\_id (unique: one per account), coins, phone\_hash (one-way hash of the verified phone number, set when it is verified; unique), signup\_ip, status (waiting\_for\_phone, credited, refused — that phone already had a bonus, voided), credited\_at, voided\_by, void\_reason, created\_at | The coins and the creator's point are added when the account's phone is verified; phone\_hash stops the same phone number getting the bonus twice |
| CoinTransaction | user\_id, amount (+ or −), reason (signup\_bonus, voided, admin\_adjustment; spending later), ref\_id, balance\_after, created\_at | Rows are only added, never changed; User.coin\_balance changes in the same transaction and never goes below 0 |
| ReelRequest | shop\_id, title, details, creator\_offer, images (0–3), category\_ids, ends\_at, status (open, closed, removed), view\_count, contact\_tap\_count, created\_at | Placed at the shop's pin; readable only by active creators |
| Changed tables | CreatorVideo + creator\_id (empty for shop videos), paid\_partnership; User + coin\_balance; Report target\_type + reel\_request | Posting a reel needs an active creator profile, or the shop dashboard (S-20) |

- Adding the sign-up coins is one transaction: the sign-up row moves to `credited`, the coin transaction is added and the balance changes, so a retry or a double tap never gives coins twice.
- Deleting an account deletes the creator profile, applications, screenshots, code, coins and coin history. Code sign-ups are kept without the user, so creators' points stay right, and so is the phone hash, so the same phone number can't collect the bonus again on a new account, as with other counts (U-20).

### Build order

The MVP videos (U-24 – U-27, S-20, A-11a) come first; they are not started yet. Then the programme is built in three stages, each going live on its own:

| Stage | Requirements | What is built | Estimate |
| --- | --- | --- | --- |
| 1. Creators | CR-01 – CR-05, CR-15, CR-16 | Applications with private screenshot upload, verification code, review queue, creator dashboard, creator-only posting with the channel check, creators directory | About 4–5 days backend, 4 days frontend |
| 2. Sign-up codes, coins and ranking | CR-06 – CR-09, CR-11, CR-17, CR-18 | Code made on approval, the Creator code box at sign-up and the sign-up link, coin ledger and wallet, points job, the new Videos order, abuse alerts and voiding, settings | About 5 days backend, 4 days frontend |
| 3. Reel requests | CR-12 – CR-14 | Shop request form and stats, creators' list, reports | About 3 days backend, 3 days frontend |

With one backend and one frontend developer working in parallel that is about 2½ to 3 weeks, tests included. Stage 2 can go live before coins can be spent, because new users get them at sign-up. But once the app shows 10 coins = ₹1, every coin given out is money Adsapp will owe when spending opens, so the first use (CR-10) should be decided soon after.

### Not in this release

- No chat, applications, contracts, payments or commission between shops and creators.
- No video uploads: YouTube Shorts links only; Instagram Reels come with U-28.
- No automatic subscriber check through the YouTube Data API (a possible later step).
- No spending of coins (CR-10).

## 10. Data model and business rules

One PostgreSQL database holds every table; locations are PostGIS points so radius search runs inside the database. The tables below are the MVP set; the AI Studio tables from section 9 and the creator programme tables from section 9a are added in Phase 2.

| Table | Key fields | Notes |
| --- | --- | --- |
| User | id, phone, phone\_verified\_at, email, email\_verified\_at, name, role (user, owner, staff, super\_admin, admin, manager, support), status, created\_at | Phone and email each unique; guests have no row |
| AdminCredential | user\_id, password\_hash, otp\_required, last\_login\_ip | Admin roles only |
| Address | user\_id, label, location (point, required), line, area, landmark, pincode, is\_default | Saved locations: browse from them and deliver to them |
| Pincode | pincode, name (main post office locality), district, state, centre (point, when India Post has one) | India Post directory, imported; about 19,000 rows |
| Place | pincode, centre (middle of its live shops), radius\_km, shop\_count | Rebuilt every hour from live shops' pins (U-38) |
| Category | name, icon, sort\_order |  |
| Shop | owner\_id, category\_id, name, location (point), pincode (required with the location), pincode\_suspect, timings, photos, signboard\_photo, status (setting up, going live, live, paused, suspended), status\_reason, published\_at, went\_live\_at, delivery\_addon\_until, delivery\_enabled, delivery\_radius\_m, delivery\_fee, min\_order\_value, free\_delivery\_above, delivery\_time\_min/max, delivery\_hours, follower\_count | Visible only when live |
| Plan / Subscription | limits; shop\_id, plan\_id, razorpay\_subscription\_id, status, current\_period\_end, delivery\_addon\_active |  |
| Payment | for (subscription, banner, event), amount, gst, method, razorpay\_payment\_id, status, invoice\_url |  |
| Item | shop\_id, name, photo, category, price, offer\_price, in\_stock, is\_hidden | Offer items = offer\_price not null |
| Offer | shop\_id, title, images (1–3 Spaces keys in display order; the first is the cover), discount\_type, discount\_value, terms, valid\_from, valid\_to, status, item\_ids, like\_count | At least 1 and at most 3 images |
| Coupon (template) | offer\_id, total\_limit, per\_user\_limit, claimed\_count, expires\_at | One per offer |
| CouponClaim | coupon\_id, user\_id, code, qr\_payload, status (issued, redeemed, expired), redeemed\_by, redeemed\_at | Unique (coupon\_id, user\_id) |
| Follow | user\_id, shop\_id, created\_at | Unique pair |
| Like (OfferLike, EventLike) | user\_id, offer\_id or event\_id, created\_at | One row per user per post; like and unlike change the post's like\_count in the same transaction; daily like totals are counted from these rows; deleted with the account |
| Notification | user\_id, type, shop\_id, offer\_id, title, body, read\_at | Bell list |
| PushSubscription | user\_id, fcm\_token, device, last\_seen | Browser push |
| Order | shop\_id, user\_id, address (home delivery only), subtotal, delivery\_fee, total, payment\_method (cash on delivery), status, note |  |
| OrderItem | order\_id, item\_id, name, price\_at\_order, quantity | Price copied at order time |
| OrderStatusEvent | order\_id, status, actor\_id, reason, created\_at | Drives the order timeline |
| Banner | shop\_id, image, starts\_at, ends\_at, status | Shown within `bannerReachKm` of the shop's pin |
| ShopEvent | shop\_id, user\_or\_device\_id, type (visit, share, coupon\_click, item\_click, follow, claim, redeem, order), ref\_id, created\_at | Raw events, partitioned by month |
| ShopDailyStats | shop\_id, date, followers, visitors, likes, coupon\_clicks, item\_clicks, buyers, orders, redemptions | Rolled up from ShopEvent; feeds the charts |
| SupportTicket / ActivityLog | as in v1.0 |  |
| CreatorVideo | user\_id, by\_shop (true when posted from the shop dashboard, S-20), platform (youtube; instagram in Phase 2), external\_id, title, thumbnail\_url, channel\_name, caption, location (point), place\_name, shop\_id (optional tag), status (live, hidden, removed, unavailable), report\_count, checked\_at, created\_at | Unique (platform, external\_id); GiST index on location; deleted with the account; `hidden` is set only by a manager |
| Event | user\_id, shop\_id (optional tag of the poster's own shop), title, description, starts\_at, ends\_at, location (point), place\_name, images (1–3 Spaces keys in display order), status (draft, live, paused, ended, removed), payment\_id, price\_paid, like\_count, report\_count, went\_live\_at, created\_at | GiST index on location; live only after a verified payment; deleted with the account (its Payment row is kept) |
| Report | reporter\_id, target\_type (shop, offer, coupon, item, video, event), target\_id, reason, note, photo, status (open, dismissed, actioned), handled\_by, handled\_at | One open report per user per target. Reports never pause, hide or remove anything by themselves: the 3rd different user with an open report on a shop, video or event alerts the managers, and only a manager or above acts (A-11, A-11a, A-11b) |

### Rules the API enforces

- Radius search returns only live shops, live offers, active coupons and active banners within at most 30 km. Offers and events are ordered by score (Feed ranking, below); shops and videos nearest first (videos by creator points once the creator programme is live, section 9a).
- Plan limits are checked every time a shop adds an offer, item, coupon or banner.
- Claiming is one row per user per coupon; redeeming is one atomic update, so a second scan fails.
- Every offer has 1 to 3 images; an offer with none can't be created or saved (`OFFER_IMAGE_REQUIRED`).
- A user likes a post (offer or event) at most once (unique row); like and unlike update the post's `like_count` in the same transaction; owners and staff can't like their own shop's offers, and posters can't like their own events.
- A shop can only redeem coupons and see orders that belong to it.
- Every order status change writes an OrderStatusEvent; status can only move forward along the allowed path.
- Item price is copied into OrderItem, so later price edits never change an existing order.
- Visitors are counted once per user or device per shop per day.
- Creator videos use the same radius search as shops (at most 30 km, nearest first — by creator points once the creator programme is live, section 9a — cached 60 s) and return only `live` videos; a YouTube video can be posted once; a daily job re-checks videos with YouTube and marks deleted or private ones `unavailable`; reports never hide a video by themselves; only a manager or above hides or removes it.
- Events use the same radius search as offers (at most 30 km, cached 60 s) and return only `live` events that haven't ended. An event goes live only after its payment is verified, has 1 to 3 images and a place in India, and ends at most \[30\] days after it was posted. Reports never pause an event by themselves; only a manager or above pauses or removes it.

### Feed ranking

The offers feed (U-05), offer search and the events feed (U-30) show the most popular nearby posts first (U-34). The server takes the posts inside the user's radius (at most 30 km) and gives each one a score; the highest score comes first.

**score = (likes + 1) × nearness × freshness × premium**

| Part | Formula | Effect |
| --- | --- | --- |
| Likes | likes + 1 | More likes, higher score; the +1 lets a post with no likes still rank |
| Nearness | 1 ÷ (1 + km ÷ 5) | 1 next to the user, 0.71 at 2 km, 0.5 at 5 km, 0.33 at 10 km, 0.14 at 30 km |
| Freshness | 1 ÷ (1 + days ÷ 7) | 1 on the day the post goes live, 0.5 after a week, 0.19 after a month |
| Premium | ×1.5 for offers from shops whose package has priority ranking (Premium packages by default), otherwise ×1 | Premium wins when likes are close but can't buy the top spot: a Premium offer with 0 likes still ranks below an offer with 1 like at the same distance and age. Events never get it, since every event pays the same price |

Example, all posts seen at the same moment:

| Post | Likes | Distance | Age | Score | Order |
| --- | --- | --- | --- | --- | --- |
| A | 10 | 2 km | 1 day | 11 × 0.71 × 0.88 = 6.9 | 1st |
| B | 2 | 500 m | today | 3 × 0.91 × 1 = 2.7 | 2nd |
| C | 15 | 1 km | 30 days | 16 × 0.83 × 0.19 = 2.5 | 3rd |
| D | 12 | 28 km | 1 day | 13 × 0.15 × 0.88 = 1.7 | 4th |
| E | 0 | 300 m | today | 1 × 0.94 × 1 = 0.9 | 5th |

The more-liked post A comes before the nearer post B, but a post far away (D) or a month old (C) no longer stays on top on likes alone.

- Distance is measured from the user's location to the shop's pin (offers) or the event's place. Age counts from when the post went live: an offer from the later of its publish time and its valid-from date, an event from its verified payment.
- Equal scores: nearer first, then newer.
- 5 km, 7 days and ×1.5 are settings the super admin can change in A-09 (written to the activity log); no code change is needed.
- The server computes the score for the posts in the radius. The ranked list for a rounded location (about 1 km), radius and filters is cached for 60 seconds and pages of 20 are served from it, so posts don't jump or repeat while scrolling; new likes move a post within a minute.
- Users can switch the sort to Nearest or Newest (U-07). The shops list (U-06) stays nearest first. The videos feed (U-24) is nearest first until the creator programme orders it by creator points (section 9a, Reel ranking).
- Offer banners (U-04) rotate with Premium shops' banners first, then by the score of the offer they open.

## 11. Non-functional requirements

| Area | Requirement |
| --- | --- |
| Performance | Radius feed (including the score order) under 500 ms server time at the 95th percentile for 30 km; first page load under 3 s on a mid-range Android on 4G; images served from CDN as WebP in 3 sizes |
| Capacity at launch | 10,000 monthly active users, 500 shops, 50 requests a second at peak, with no code change |
| Scale path | 10× traffic by adding API servers and resizing the database, with no rewrite (section 12) |
| Notifications | A new offer reaches the in-app bell of all followers within 1 minute; push sent in batches |
| Availability | 99.5% monthly uptime; browsing works even if WhatsApp, push or payments are down |
| Security | OTP login, short-lived access tokens with refresh, server-side role checks, rate limits on OTP, follow, like, claim and order; database and cache reachable only on the private network |
| Payments | Card and UPI data handled only by Razorpay; every webhook verified by signature and processed once |
| Privacy | Data hosted in India (Bengaluru); consent, privacy policy and account deletion per the Digital Personal Data Protection Act, 2023; phone numbers shown to shops only for their own orders |
| Devices | Android 9+ Chrome, iOS 16.4+ Safari (needed for web push from the home-screen app), latest desktop Chrome, Edge, Safari, Firefox; 360 px to 1920 px wide |
| Accessibility | Text contrast 4.5:1, tap targets 44 px, readable at 200% zoom, keyboard use on laptop |
| Backups | Daily database backups with 7-day point-in-time restore; media in Spaces; a restore tested before launch |
| Monitoring | Error tracking, uptime checks, server and database alerts, billing alerts (section 13) |
| Audit | Activity log for admin actions, refunds and order status changes, kept 1 year |

## 12. System architecture and scalability

Adsapp runs as stateless Docker containers behind Cloudflare, with all state in managed services — PostgreSQL + PostGIS for data, Valkey for cache and queues, Spaces for files — so it grows by adding app servers and resizing services, not by rewriting code.

&#91;embedded content: Adsapp architecture · DigitalOcean BLR1 + outside services\]

Browsers load pages through Cloudflare and images straight from the Spaces CDN. The API and worker call WhatsApp, email, payment, push and map services over the internet, and Razorpay calls back into the API by webhook.

### Technology stack

| Layer | Technology | Why |
| --- | --- | --- |
| Web app | Next.js (React), PWA, server-rendered shop and offer pages | One codebase for phone, tablet and laptop; shareable, search-friendly pages |
| API | Node.js, NestJS, TypeScript, REST with OpenAPI docs | Shared by web, admin and the Phase 2 mobile app |
| Worker | Same codebase running BullMQ job processors | Notifications, image resizing, WhatsApp, email, analytics rollups |
| Database | DigitalOcean Managed PostgreSQL + PostGIS, connection pool | Radius search, transactions, automatic backups |
| Cache and queues | DigitalOcean Managed Caching for Valkey (Redis-compatible) | Feed cache, OTP and rate-limit counters, job queues |
| Files | DigitalOcean Spaces with built-in CDN | Photos, posters, banners, invoices |
| Edge | Cloudflare (free plan) | DNS, SSL, firewall, caching of static files |
| Login | Phone OTP by WhatsApp (Meta Cloud API authentication template; no SMS since 7 Dec 2026), email OTP via a transactional email service, Sign in with Google (Google Identity Services), JWT access + refresh tokens |  |
| Payments | Razorpay Subscriptions and Payments | Plans, banner slots and event posts |
| Maps | Browser geolocation, Google Maps JavaScript API and Places |  |
| Push | Firebase Cloud Messaging web push | Follower notifications, new-order alerts |
| Deploy and monitor | Docker, GitHub Actions, container registry, DigitalOcean Monitoring, Sentry, UptimeRobot |  |

### Design rules that make it scale

1. **Stateless app servers.** No sessions or files on a server: tokens live in the browser, files in Spaces, shared state in Valkey. Any server can answer any request, so a second server behind the load balancer doubles capacity.
2. **Radius search inside the database.** Locations are `geography(Point, 4326)` columns with a GiST index; queries use `ST_DWithin` with the radius capped at 30,000 m; then the offers and events feeds are ordered by score (section 10, Feed ranking), shops and videos by distance. The ordered results for a rounded location (about 1 km), radius and filters are cached in Valkey for 60 seconds, and pages are served from that cached list.
3. **Uploads go straight to Spaces.** The API issues a short-lived pre-signed URL, the browser uploads directly, and the worker makes WebP sizes; pages load images from the CDN.
4. **Slow work goes to the queue.** Follower notifications, push, WhatsApp, email, image processing, rollups and each shop's go-live 1 hour after publishing run on the worker, so the API answers fast; a shop with 5,000 followers is notified in batches of 500.
5. **Events in, rollups out.** Visits and clicks are written to ShopEvent in batches; a job rolls them into ShopDailyStats every 15 minutes; dashboard charts read only the rollup.
6. **Pooled database connections.** The API connects through the managed database's connection pool, never one connection per request.
7. **Private network.** Database and Valkey accept connections only from app servers inside the VPC; servers accept web traffic only from Cloudflare.
8. **Idempotent money.** Razorpay webhooks are verified by signature and stored by event ID, so a repeat never double-counts.
9. **One image, many environments.** The same Docker image runs in staging and production; secrets come from environment variables, never from code.

### Scaling stages

| Stage | Trigger | What changes |
| --- | --- | --- |
| Launch (MVP) | Up to about 10,000 monthly active users | 1 app server, 1 worker, 1 GiB database, 1 GiB Valkey |
| Growth | App server CPU above 70% for a week, or the mobile app launch | 2–3 app servers behind a load balancer, larger worker, 2–4 GiB database with a standby node |
| Scale | 100,000+ monthly users or several cities | Read replica for feed queries, larger Valkey, autoscaling on App Platform or Kubernetes, events moved to a separate analytics store |

### Choosing the AI image provider (Phase 2)

Candidates include OpenAI's image API, Google's Imagen / Gemini image models, and FLUX models through a hosted API such as Replicate or fal.ai. The choice is made on a 30-image test using real Kerala shop products, scored on scene quality, keeping an uploaded product recognisable, cost per 1080 px image, speed under 30 s, built-in safety filtering with a commercial licence, and a policy of not training on uploads.

## 13. Infrastructure and services: setup and correct use

At launch Adsapp needs about **$83 a month on DigitalOcean** plus usage-based WhatsApp, email and map fees — roughly **₹9,000–11,500 a month in total**. Every account is opened in the company's name; all DigitalOcean resources sit in the Bengaluru region (BLR1) so data stays in India.

### 13.1 DigitalOcean resources at launch

| Resource | Size | Used for | US$ / month |
| --- | --- | --- | --- |
| Production app Droplet | Basic, 2 vCPU / 4 GiB | Next.js web and NestJS API containers | 24.00 |
| Worker Droplet | Basic, 1 vCPU / 2 GiB | Queue jobs, image resizing, notifications, rollups | 12.00 |
| Staging Droplet | Basic, 1 vCPU / 2 GiB | Full test copy, with its own PostgreSQL and Valkey in Docker | 12.00 |
| Managed PostgreSQL | 1 vCPU / 1 GiB, 10 GiB disk, single node | All data, PostGIS radius search | 15.15 |
| Managed Caching for Valkey | 1 vCPU / 1 GiB | Feed cache, OTP and rate limits, job queues | 15.00 |
| Spaces + CDN | 250 GiB storage and 1 TiB transfer included | Photos, posters, banners, invoices | 5.00 |
| **Total** |  |  | **≈ 83 (≈ ₹8,700 with 18% GST at ₹88 per $)** |

Droplet backups are not bought: app and worker servers hold no data and are rebuilt from Docker images in minutes, while the managed database has automatic daily backups with point-in-time restore. At the Growth stage add a second app Droplet ($24), a load balancer (about $12), a 2 GiB database ($30.45) and a standby node. Prices: [Droplets](https://www.digitalocean.com/pricing/droplets), [Managed Databases](https://www.digitalocean.com/pricing/managed-databases), [Spaces](https://docs.digitalocean.com/products/spaces/details/pricing).

### 13.2 Setting up DigitalOcean correctly (days 1–2)

1. **Account.** Create a DigitalOcean Team in the company's name; add developers as members, turn on two-factor login for everyone, and set a billing alert at about $120.
2. **Project and network.** Create a project "Adsapp" and a VPC in BLR1 for production; staging gets its own VPC. Every resource below goes into that VPC.
3. **PostgreSQL.** Create the cluster in BLR1 inside the VPC; under Trusted sources allow only the app and worker Droplets; create database `adsapp` and an app user (never use `doadmin` in the app); run `CREATE EXTENSION postgis;`; create a connection pool in transaction mode and give the API the pool's private connection string with SSL required.
4. **Valkey.** Create Managed Caching for Valkey in the same VPC with the same trusted sources; set the eviction policy to `noeviction`, because BullMQ queues must never be dropped; give every cache key an expiry so memory stays bounded; connect over TLS.
5. **Spaces.** Create bucket `adsapp-media` in BLR1 with file listing off and the CDN on; create an access key limited to this bucket; add a CORS rule that allows uploads only from the Adsapp domains; make generated image sizes public-read, keep invoices private and serve them through short-lived signed links.
6. **Droplets.** Ubuntu LTS with Docker, in BLR1 and the VPC; SSH keys only, no passwords; the monitoring agent on; a non-root deploy user; automatic security updates on.
7. **Cloud Firewall.** App Droplet: ports 80 and 443 only from Cloudflare's IP ranges, SSH only from the team's IPs. Worker: no public inbound ports at all.
8. **Cloudflare.** Point `adsapp.in`, `api.adsapp.in` and `admin.adsapp.in` at the app Droplet with the proxy on; SSL mode Full (strict) with a Cloudflare origin certificate on the server's reverse proxy; turn on the managed firewall rules and one rate-limiting rule on the server-rendered shop, offer, event and video pages (the free plan allows one; the API limits OTP and logins itself; decided 16 Dec 2026, settings in `infra/deploy/README.md` step 4).
9. **Deploys.** GitHub Actions runs tests, builds one Docker image per merge, pushes it to a container registry, deploys to staging automatically and to production after a manual approval; database migrations run as their own step before new containers start.
10. **Monitoring.** DigitalOcean alerts for CPU above 80% for 5 minutes, memory above 85%, disk above 80%, and database CPU and connections; Sentry in web, API and worker; UptimeRobot checks the site, API health and admin every minute.
11. **Restore test.** Before launch, restore the database to a new cluster from a backup and confirm the app runs on it.

### 13.3 Outside services

| Service | Used for | How to set it up and use it correctly | Cost |
| --- | --- | --- | --- |
| Meta WhatsApp Cloud API (replaces MSG91 SMS, 7 Dec 2026) | Phone OTP, order alerts to shops | Meta business verification on **day 1**, a business number, and the templates approved: `adsapp_verification_code` (authentication) and `shop_new_order` (utility). 6-digit OTP, 5-minute expiry, max 3 per number per 10 minutes. Until WhatsApp is live, email OTP is the fallback | Per message at Meta's India rate card (authentication and utility categories); recheck before launch. The SMS prices that were here no longer apply | About ₹0.15–0.25 per SMS + GST; DLT entity fee on some portals about ₹5,000 + GST ([1](https://echai.ventures/d2c/d2c-whatsapp-sms/which-sms-marketing-platform-should-a-small-business-use), [2](https://richautomate.in/blog/sms-api-pricing-india-2026)) |
| Transactional email (Amazon SES Mumbai or Brevo) | Email OTP, invoices, order and approval emails | Verify the domain with SPF, DKIM and DMARC; send from `no-reply@adsapp.in`; keep transactional mail separate from any marketing | About ₹0–500 a month at pilot volume |
| Razorpay | Plan subscriptions, banner and event payments | Complete company KYC from day 1; build in test mode; create plans through the Subscriptions API; webhook to `/webhooks/razorpay` with a secret; verify every signature; switch keys to live after KYC | Per-payment fee + GST, billed by Razorpay |
| Google Maps Platform | Map view, place search, address autocomplete | Use browser geolocation for "my location"; separate browser and server keys; restrict the browser key to Adsapp domains and only Maps JavaScript and Places; set daily quotas and a budget alert; cache geocoding results | Free monthly usage, then per request |
| Firebase Cloud Messaging | Browser push to followers and shops | Create a project and web app, add the VAPID key and a service worker to the PWA, store tokens in PushSubscription, delete tokens that fail. On iPhone, push works only after the user adds Adsapp to the Home Screen | Free |
| YouTube (oEmbed + embedded player) | Creator videos (U-24, U-25) | Check pasted links with `https://www.youtube.com/oembed?url=…&format=json` (no API key; send the Short as a `watch?v=` URL); play with `https://www.youtube-nocookie.com/embed/<id>` in a 9:16 iframe loaded only on tap; allow that domain in the CSP `frame-src`; follow YouTube's embed terms (no hiding the YouTube branding) | Free |
| Cloudflare, Sentry, UptimeRobot | Edge security, errors, uptime | Free plans are enough for the pilot | Free |
| Domain | `adsapp.in` or the brand's choice | Registered in the company's name, DNS on Cloudflare | About ₹1,000–1,200 a year |

### 13.4 Monthly running cost

| Item | Pilot (MVP) | Growth stage |
| --- | --- | --- |
| DigitalOcean, incl. 18% GST | ≈ ₹8,700 | ≈ ₹15,000–19,000 |
| WhatsApp OTP and order alerts (SMS-era estimate, recheck at Meta's rates) | ≈ ₹500–1,500 | ≈ ₹2,500–5,000 |
| Transactional email | ₹0–500 | ≈ ₹500 |
| Google Maps beyond free usage | ₹0–1,000 | ₹0–3,000 |
| **Total per month** | **≈ ₹9,000–11,500** | **≈ ₹18,000–27,500** |

Estimates at November 2026 prices and ₹88 per US$; actual bills follow usage. Razorpay fees and the domain are extra.

## 14. MVP delivery plan

**Update 7 Dec 2026:** the 10 December date is off; launch date not set yet; the company will announce it. Launch covers all of Kerala, then all of India about a week later (decided 7 Dec 2026). The plan below is kept for history.

The web MVP — end user app, shop owner dashboard and admin panel with every P0 requirement — goes live on 10 December 2026, a week later than the 3 December first planned. The 27 days are tight but workable for a team of three only if the scope above stays frozen and anything new moves to Phase 2.

&#91;embedded content: 20-day MVP plan · 14 Nov – 3 Dec 2026\]

Work runs in parallel from day 3; staging gets a working build every evening, and the company sees a demo on days 7, 14 and 18.

### Who builds what

| Developer | Days 1–7 (14–20 Nov) | Days 8–14 (21–27 Nov) | Days 15–27 (28 Nov – 10 Dec) |
| --- | --- | --- | --- |
| Project lead / backend | DigitalOcean setup, schema, OTP login, shops, items, offers, coupons API | Follow, notifications, queues, orders API, Razorpay plans | Rollups, admin APIs, load test, security checks, production deploy |
| Frontend developer 1 | Design system, location and radius, feed, list and map, shop page | Follow, coupon wallet, cart, order tracking, notification bell, push | PWA install, cross-device testing, polish |
| Frontend developer 2 | Owner sign-up, shop registration, items, offers and coupons screens | Orders board with timeline, Redeem scanner, insights charts | Admin panel, subscriptions and payments views, testing |

### What the timeline depends on

- Company decisions by day 3: plan prices and limits, categories, pilot area, logo and colours.
- Meta business verification (WhatsApp) and Razorpay KYC started on day 1 in the company's name; if WhatsApp is not approved by launch, phone OTP starts later and email OTP is used meanwhile.
- Feedback on each demo within 24 hours.
- No new features after the feature freeze on \[5 December\] (moved from 28 November with the launch); the last three working days, 7–9 December, are for testing and fixes only.

### After go-live

| Release | Timing | Scope |
| --- | --- | --- |
| Pilot support | 10–24 Dec 2026 | Daily fixes, shop onboarding help, performance tuning |
| Phase 2a — mobile app | About 8 weeks from mid-December | Android and iOS app with Shop mode on the same API |
| Phase 2b — growth features | Alongside 2a | Online order payment, reviews, Instagram Reels in videos, banner purchase, AI Offer Creative Studio, creator programme in three stages (section 9a, Build order) |

## 15. Risks, open questions and sign-off

### Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Timeline slips past 10 December | Late launch | Scope frozen on day 3; daily staging builds; demos on days 7, 14, 18; P1 items stay out |
| WhatsApp templates or business verification not approved by launch | No phone OTP at launch | Start on day 1; email OTP works from day 1 as the fallback |
| Razorpay KYC delayed | Paid plans cannot be bought online | Start on day 1; a super admin activates plans manually until payments are live |
| Too few shops at launch | Users do not come back | Grow dense places first (U-38); bulk add by CSV; field team signs the first 100–200 shops |
| Coupon misuse (screenshots, reuse) | Shops lose trust | One claim per user, shop-confirmed redemption only, atomic redeem |
| Fake or abandoned pay-on-delivery orders | Shops waste time | OTP-verified users only; daily order limit per user; shops can reject; repeated no-shows block the user |
| Too many notifications | Users unfollow or block push | Daily cap per shop; users can mute a shop |
| iPhone push needs the Home Screen app | Some iOS users miss alerts | In-app bell always works; prompt to add to Home Screen; native app in Phase 2 |
| Sudden traffic growth | Slow feed, higher bills | Feed cache, rate limits, the scaling stages in section 12, monthly cost report |
| Fake or wrong shop listings, since shops go live without admin confirmation | Misleading offers and coupons; users lose trust | Verified phone and email (OTP), map pin, report button (the 3rd reporter alerts the managers), daily spot checks of new shops |
| Offensive, spam or reposted creator videos | Users and shops lose trust; legal exposure as a platform hosting user posts | Login required to post; \[5\] posts per user per day; each video once; report button; the 3rd reporter alerts the managers, who check the video and hide or remove it (A-11a); creators who break the rules lose posting; YouTube's player always shows the real channel |
| IT Rules 2021 (intermediary duties for user posts) | Legal risk | Publish a grievance officer and contact in the app; acknowledge complaints and remove unlawful content within the legal time limits; since reports never take anything down by themselves, managers check the report queues every day and act on a 3rd-report alert at once; keep moderation records in the activity log; legal review before launch |
| False reports from competitors | Genuine shops paused | Only OTP-verified users can report; one report per user per shop; 3 different users alert the managers, and only a manager or above pauses a shop; repeat false reporters lose the report option |
| Fake likes from friends or fake accounts | Misleading like counts; posts pushed up the feed | Only OTP-verified users can like; one like per user per post; owners and staff can't like their own shop's offers, and posters can't like their own events; rate limit on likes; likes are only one part of the score (distance and age count too) |
| Offensive or fake events, with photos uploaded by users | Users lose trust; legal exposure for hosting user photos | Login and payment needed to post; report button on every event; managers check every report (A-11b) and remove unlawful content within the IT Rules time limits; posters who break the rules lose posting |
| Shops use cheap events as long-running adverts | Fewer shops buy plans or banners | An event stays up at most \[30\] days; the super admin sets the event price |
| Offer photos, likes, shares and paid events added on 24 November, after the day-3 scope freeze | 10 December launch at risk | Events reuse the video feed's radius search, the report flow and Razorpay one-time payments; progress checked at the day-14 demo |
| Shops with no good photo can't post an offer | Fewer offers at launch | The phone camera opens straight from the offer form; the field team helps the first shops; the AI Studio makes offer images in Phase 2 |
| Creator programme added on 28 November | 10 December launch at risk if all of it is built before launch | Phase 2 by default, built in three stages (section 9a, Build order); the MVP videos come first |
| Faked or borrowed subscriber screenshots | Creators approved who don't own the channel or don't meet the minimum | Verification code in the channel's description, checked by a manager on the public channel page; one creator per channel; managers can revoke a creator at any time |
| Fake sign-ups with a creator's code | Each fake account pushes the creator's reels up and costs Adsapp ₹1 in coins | The bonus needs a phone number verified by a WhatsApp code, which is much harder to get in bulk than email addresses or Google accounts; one bonus per phone number, even after deleting the account; only new accounts, one code each; alerts on many sign-ups from one network; spike alerts; managers void sign-ups and revoke the creator (CR-17) |
| The coin bonus depends on WhatsApp codes | If WhatsApp is down, has hit its daily code cap, or Meta approval is late, new users can't get their coins yet | The code stays saved on the account, and the coins and the point are added whenever the phone is verified |
| Codes passed around just for the bonus | New users type any code they find (codes like `ADHI-25-W` are also easy to guess) to get 10 coins, so points show who spreads the code most, not whose reels are best | Each account gets 10 coins whichever code it uses, so guessing gives nothing extra; points count only the last 30 days; spike alerts; ranking still weighs distance and age |
| Big creators fill the top of the Videos tab | New and small local creators are rarely seen; distance matters less once points are high | Points count only the last 30 days; freshness; at most 2 reels per creator per page; ranking settings change without code (CR-18) |
| Coins worth ₹1 per 10 but no use yet | Every coin given out is money Adsapp will owe once spending opens (10,000 sign-ups = ₹10,000); users who see a rupee value with nothing to spend it on lose trust; lowering the value later upsets them | The overview shows the coins users hold and their rupee value (CR-17); decide the first use soon (CR-10); legal and tax review before spending opens |
| Coins treated as a payment instrument | RBI rules on prepaid payment instruments could apply if coins can be bought, transferred or cashed | Coins are only earned, never bought, transferred or cashed out; legal review before CR-10 is built |
| Paid reels not disclosed | Breach of the ASCI influencer guidelines, the government's endorsement guidelines and YouTube's paid-promotion rules | Paid partnership tick and label (CR-04, CR-05); the creator terms make the creator responsible for disclosing it on YouTube too |
| Shop–creator deals happen outside Adsapp | Adsapp can't settle disputes, can't see whether a reel was made or paid for, and earns nothing from the deal; a scam by either side still reflects on Adsapp | A note on every request that Adsapp isn't part of the deal; reports on requests (CR-14); managers can pause shops and revoke creators; request views and contact taps for the shop |
| Creators repost other people's videos | Their points rank someone else's content | The video's channel must match the creator's approved channel (CR-05); "not my video" reports (U-27) |
| Screenshots hold personal data | YouTube Studio screenshots can show email addresses, earnings and other private details | Private storage, short-lived links for managers only, deleted 30 days after the decision (DPDP Act 2023) |
| More moderation work | Applications, code abuse and reel requests add to managers' daily queues | Queues sorted by age and reports; alerts only on spikes |

### Open questions for the company (needed by day 3)

- [ ] Prices of the 9 paid packages (section 4), set by the super admin in A-09. (Decided 3 Dec 2026: 10 packages, no add-ons, every limit and price admin-set per package; no pickup orders, orders only with a Delivery package.) Open: are Basic + Delivery and Premium + Delivery (without Appointments) needed?
- [ ] Pilot city and area; categories; how many shops per category at launch?
- [ ] Delivery: does every shop deliver itself, and is there a maximum delivery distance?
- [ ] Should Free-plan shops appear in the radius feed, or only in search?
- [ ] Daily notification limit per shop, and whether shops can pay to send more.
- [ ] Banner price and number of slots per area.
- [ ] How should very small shops with no smartphone at the counter redeem coupons?
- [ ] Who is the super admin (one person), and how many admins, managers and support staff are needed?
- [ ] Legal review of the terms of use and privacy policy (and, for Phase 2, the AI content label).
- [ ] Shop videos (S-20): how many per plan, and should Free shops get any? Creator videos: daily post limit per user (5 assumed); who is the grievance officer under the IT Rules; should owners be able to tag only their own shop or any shop?
- [ ] Paid events: price per event; the most days an event can stay up (30 assumed); refund rule (assumed: refund only when a paid event fails to go live, not when the poster deletes it or a manager removes it).
- [ ] Creator programme (section 9a): build it after the 10 December launch (assumed), or bring stage 1 (creators) into the MVP? Minimum YouTube subscribers (1,000 assumed); should Instagram followers count once Instagram Reels are in; can shop owners also become creators (assumed: no)?
- [ ] Creator codes and coins (decided: a code like `ADHI-25-W` made on approval, 10 coins for signing up with it, 10 coins = ₹1): how many days after sign-up a code can still be entered (7 assumed); points window (30 days assumed); what coins can be spent on, whether they expire, and who pays for what they buy (Adsapp, shops or both).
- [ ] Reel requests: free for every shop (assumed) or only on paid plans; how many open at a time per shop (3 assumed) and for how long (30 days assumed)?

### Sign-off

|  | For the company | For the developer |
| --- | --- | --- |
| Name |  | Sharon |
| Designation |  |  |
| Signature |  |  |
| Date |  |  |
