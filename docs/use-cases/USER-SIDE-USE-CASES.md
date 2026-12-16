# User side — use cases

What guests and customers can do in the Adsapp web app (phone, tablet or laptop; installs to the home screen as a PWA). Written 11 December 2026 against PRD v1.3, the server rules and the built screens. Deeper detail for three areas lives in its own document: home delivery orders in [SHOP-DELIVERY-SYSTEM.md](SHOP-DELIVERY-SYSTEM.md), tokens in [SHOP-APPOINTMENT-SYSTEM.md](SHOP-APPOINTMENT-SYSTEM.md) and events in [USER-EVENTS-LISTING.md](USER-EVENTS-LISTING.md).

## 1. Who is on the user side

| Who | How they get in | What they can do |
| --- | --- | --- |
| **Guest** | Opens the site; no account | Browse everything: banners, offers, coupons, shops, items, events, videos, places. Share links |
| **Customer** (`user`) | Phone code by WhatsApp, email code, or Continue with Google. The account is made at the first login | Everything a guest can, plus like, follow, get coupons, order, book tokens, post events and videos, report, raise tickets |
| **Creator** | A customer a manager has approved (creator programme) | Everything a customer can, plus post reels from their own YouTube channel, share a creator code, see shops' reel requests |
| **Shop owner as a customer** (`owner`) | Logs in by phone or email code (never Google) | Everything a customer can **except at their own shop**: no liking its offers, claiming its coupons, ordering from it or booking a token there. Can't apply to be a creator or use creator codes |
| **Shop staff** | Login ID + password from the owner | None of the customer features. Staff accounts are shop-only |

**The login gate.** Browsing never asks for a login. Login is asked only at the moment it matters: Follow, Like, Get coupon, Order, Book a token, Report, Post an event or a video, Apply as a creator. After logging in the person lands back on the same screen.

## 2. Screens

| Screen | Address | Login |
| --- | --- | --- |
| Home (banners, places, shortcuts, offers and coupons feed) | `/` | No |
| Shops (list or map) | `/shops` | No |
| Search | `/search` | No |
| Shop page | `/s/<shop>` | No |
| Offer page | `/s/<shop>/offers/<id>` | No |
| Book a token | `/s/<shop>/book` | To book |
| Events, event page | `/events`, `/events/<id>` | No |
| Post an event, my events | `/events/new`, `/events/mine` | Yes |
| Videos, video page | `/videos`, `/videos/<id>` | No |
| Post a video, my videos | `/videos/new`, `/videos/mine` | Yes |
| Creator programme | `/creator`, `/creators/<id>`, `/c/<code>` | To apply |
| Coupon wallet | `/wallet` | Yes |
| Cart, orders | `/cart`, `/orders`, `/orders/<id>` | To order |
| My tokens | `/appointments`, `/appointments/<id>` | Yes |
| Notifications | `/notifications` | Yes |
| Profile, following, saved locations, coins, delete account | `/profile`, `/profile/following`, `/profile/locations`, `/profile/coins`, `/profile/delete` | Yes |
| Help and tickets | `/help`, `/help/tickets/<id>` | To raise a ticket |
| List your business (for shop owners) | `/business` | No |

Phones get a bottom bar (Home, Shops, Wallet, Orders, Profile); events, videos and tokens are reached from Home's shortcuts and the Profile page. Laptops get a side menu (Home, Explore shops, Deals near you, Events, Videos, Online orders, Coupon wallet, Appointments, Following, Notifications, Settings).

---

## 3. Getting started

### UC-U01 Set my location

**PRD:** U-01, U-02 · **Who:** anyone

1. The person opens Adsapp. The browser asks to share the location.
2. **Allowed:** the feeds use the phone's GPS position.
3. **Refused, or on a laptop:** the person types an area or a PIN code, or drops a pin on the map.
4. A logged-in customer can also pick one of their saved locations (Home, Work …).
5. The chosen location is remembered on this device for the next visit.

**Rules**
- The location goes with each request; the server never stores a guest's location.
- Anywhere in India works. A location that can't reach India gets an empty feed, not an error.

### UC-U02 Choose a radius

**PRD:** U-03 · **Who:** anyone

1. The person picks 1, 3, 5, 10, 20 or 30 km. The default is 5 km.
2. Every feed (offers, shops, events, videos, banners) shows only what is inside that circle.

**Rules:** the server refuses any other radius, and anything above 30 km.

### UC-U03 Browse by place

**PRD:** U-38 · **Who:** anyone

A *place* is a PIN code with live shops, named from India Post's directory (for example "Edappally · 142 shops").

1. With a location set, Home shows **Popular places near you**: places within 30 km with at least 10 live shops (admin setting), nearest first.
2. The person can also search places by locality name, district or PIN code.
3. Picking a place centres the feeds on it, with a radius that covers most of its shops. The radius selector still works.

**Rules:** places are rebuilt every hour from live shops. A place with fewer shops than the minimum doesn't show near the user but can still be found by search. Search only finds PIN codes that have live shops.

### UC-U04 Log in at the moment it matters

**PRD:** U-11, U-20 · **Who:** guest

1. The guest taps an action that needs an account (Follow, Like, Get coupon, Order, Book, Report, Post).
2. The login sheet opens with three ways in:
   - **Phone:** type a 10-digit mobile number → a 6-digit code arrives on **WhatsApp** → type it.
   - **Email:** type the address → a 6-digit code arrives by email → type it.
   - **Continue with Google.**
3. The first time, the sheet shows "By continuing you agree to the Terms and Privacy Policy".
4. The account is created at the first login. The person is back on the same screen and the action can go ahead.

**Rules**
- A code works for 5 minutes and allows 5 tries.
- "Resend" waits 30 seconds, then 1, 2 and 5 minutes. At most 3 codes in 10 minutes and 10 a day per phone or email.
- 10 wrong codes in an hour lock codes for that phone or email until the hour ends.
- Many code requests from one network make the next one pass an "are you human" check (Cloudflare Turnstile).
- Shop owners and staff can't use Google; they are told to log in with phone or email.

**If something goes wrong**

| Situation | What the person sees | Code |
| --- | --- | --- |
| Wrong code | "Wrong code. 4 tries left." | `OTP_INVALID` |
| 5 wrong tries on one code | "Too many wrong codes. Ask for a new one." | `OTP_TOO_MANY_ATTEMPTS` |
| Code older than 5 minutes | "That code has expired. Ask for a new one." | `OTP_EXPIRED` |
| 10 wrong codes in an hour | "Too many wrong codes. Try again in N min, or use the other option." | `OTP_LOCKED` |
| WhatsApp codes down or the daily ceiling reached | "We can't send WhatsApp messages right now. Try again in a few minutes." Email login still works | `WHATSAPP_UNAVAILABLE` |
| Human check needed | "Please complete the check to show you are not a robot.", then the same request again | `CAPTCHA_REQUIRED` |
| A shop account tries Google | "Shop accounts log in with a phone or email code." | `OTP_LOGIN_REQUIRED` |
| An admin's contact on the customer login | "Admin accounts log in through the admin panel." | `ADMIN_LOGIN_REQUIRED` |
| Blocked account | "This account is blocked. Contact Adsapp support." | `ACCOUNT_BLOCKED` |

---

## 4. Discover

### UC-U05 See area banners

**PRD:** U-04 · **Who:** anyone

1. The top of Home shows a rotating strip of banners (1600 × 600 pictures) from shops near the search circle.
2. Tapping a banner opens the shop, or the offer it links to.

**Rules**
- A banner shows to people whose search circle comes within 10 km (admin setting) of the shop.
- Only approved banners, inside their dates, of live shops on a **Premium** package. A banner that links to an offer shows only while that offer is live.
- Order: shops whose package has priority ranking first, then by the score of the offer the banner opens.

### UC-U06 Browse offers and coupons

**PRD:** U-05, U-07, U-34 · **Who:** anyone

1. Home lists live offers and coupons inside the radius, 20 at a time, loading more on scroll.
2. Each offer is a photo card: shop logo and name, distance, 1 to 3 photos (swipe, with dots), title and discount, a heart with the like count, Share, and **Get coupon** when the offer has one. Double-tapping the photo likes it.
3. The person can switch **Show**: All, Offers (no coupon), Coupons (has a claimable coupon); filter by category and Open now; and **Sort by** Popular (default), Nearest or Newest.
4. Shortcuts on Home: **Book a token** (shops that take bookings), **Home delivery** (shops that deliver), **Become a creator**.

**How Popular works** — `score = (likes + 1) × 1/(1 + km/5) × 1/(1 + days/7) × 1.5 for Premium-package shops`. More likes usually win, but a post far away or a month old doesn't stay on top on likes alone. Ties: nearer, then newer.

| Post | Likes | Distance | Age | Score | Order |
| --- | --- | --- | --- | --- | --- |
| A | 10 | 2 km | 1 day | 6.9 | 1st |
| B | 2 | 500 m | today | 2.7 | 2nd |
| C | 15 | 1 km | 30 days | 2.5 | 3rd |
| D | 12 | 28 km | 1 day | 1.7 | 4th |
| E | 0 | 300 m | today | 0.9 | 5th |

**Rules**
- Only live shops, live offers inside their dates, and coupons that can still be claimed.
- The list is cached for a minute: a new like or offer shows within a minute, and posts don't jump or repeat while scrolling.
- Distances on cards are rounded to about 1 km.

### UC-U07 Browse shops on a list or map

**PRD:** U-06 · **Who:** anyone · **Screen:** `/shops`

1. Shops inside the radius, nearest first. Inside each 1 km band, shops whose package has priority ranking come first.
2. Toggle **List** / **Map**. On the map, tapping a pin shows the shop card.
3. Filters: category, **Open now**, **Book a token** (shops taking bookings), **Home delivery** (shops that deliver).
4. A shop card shows its own **Book a token** button when the shop takes bookings.

**Note:** the map needs a Google Maps key on the server; without one the page shows a notice and the list still works.

### UC-U08 Search

**PRD:** U-07 · **Who:** anyone · **Screen:** `/search`

1. The person types 2 to 60 characters.
2. Results match shop names, offer titles and item names inside the radius.

**Rules:** searches wait for a short pause in typing. Searches have a lower per-network limit than plain browsing; too many give "Too many tries. Try again in N." (`RATE_LIMITED`).

### UC-U09 Open a shop page

**PRD:** U-08, U-09 · **Who:** anyone · **Screen:** `/s/<shop>`

The page shows:
- photos, logo, banner image, description; opening hours and **Open now / Closed**; the map pin;
- **Call** and **WhatsApp** buttons; follower count and **Follow**;
- the shop's offers and coupons;
- **items** (only for shops that take orders): items on offer first; filter by category and price; sort by price or discount; the first 50, then more on scroll;
- the **Home delivery** block when the shop delivers: delivery distance, hours, fee, minimum order, free delivery above, and whether it delivers right now;
- **Book a token** when the shop takes bookings;
- videos and live events tagged to the shop;
- **Share** and **Report**.

**Rules:** only live shops have a public page. A shop that stops taking orders keeps its items, but they disappear from the page.

### UC-U10 Open an offer or a shared link

**PRD:** U-19 · **Who:** anyone · **Screen:** `/s/<shop>/offers/<id>`

1. A shared link opens the offer, shop or event page directly, without login.
2. The page shows all photos, the discount, terms, validity, the coupon (if any), the like count, Share and Report.
3. Link previews (WhatsApp, Instagram) show the first photo, the title and the shop or poster's name.

---

## 5. Engage

### UC-U11 Like an offer or an event

**PRD:** U-29 · **Who:** customer

1. Tap the heart (or double-tap the photo). A guest gets the login sheet first.
2. The heart fills and the count goes up. Tap again to take the like back.

**Rules**
- One like per person per post. Everyone, guests included, sees the count.
- Only live posts can be liked; taking a like back always works.
- Owners and staff can't like their own shop's offers; posters can't like their own events (`FORBIDDEN`).
- 60 likes a minute per person (`RATE_LIMITED`).
- Likes stay when a post ends. Deleting the account removes that person's likes.

### UC-U12 Share

**PRD:** U-19 · **Who:** anyone

1. Tap **Share** on a shop page, offer card or event card.
2. Phones open the share sheet (WhatsApp, Instagram, any app). Laptops without a share sheet show **WhatsApp** and **Copy link**.

**Rules:** no login needed. Shares are not counted anywhere.

### UC-U13 Follow, mute and unfollow a shop

**PRD:** U-12 · **Who:** customer

1. Tap **Follow** on the shop page. The follower count goes up at once.
2. Followed shops are listed in **Profile → Following**.
3. From there the person can **mute** a shop (no offer alerts from it) or unfollow it.
4. **Profile → notification settings** switches off offer alerts from every shop at once.

### UC-U14 Get notifications

**PRD:** U-13 · **Who:** customer · **Screen:** the bell, `/notifications`

The bell shows an unread count; opening an alert opens the offer, order, token or event it is about. "Mark all as read" clears the count.

| Alert | When |
| --- | --- |
| New offer or coupon | A followed shop publishes an offer (when it starts) or adds a coupon to one; at most 3 a day per shop (admin setting); not for muted shops or with offer alerts off; only if the shop's package includes follower alerts |
| Order updates | Accepted, being prepared, on the way, delivered, declined (with reason), cancelled (with reason) |
| Token updates | Booked or confirmed; confirmed, not accepted or cancelled by the shop (with reason); cancelled because the shop didn't confirm in time; the 7 AM "Today: token #N" alert with the time window |
| Event updates | Your event is live; payment refunded; paused, live again or removed by Adsapp |
| Reports | The outcome of a report the person made |
| Creator programme | Application approved (with the code) or rejected (with the reason); coins credited or taken back |

**Known gap:** browser push is not wired yet, so alerts arrive in the bell only.

---

## 6. Coupons

### UC-U15 Get a coupon

**PRD:** U-14 · **Who:** customer · **Where:** offer card, coupon card, shop page, offer page

1. Tap **Get coupon**. A guest logs in first.
2. A coupon dispenser opens and prints the coupon as a ticket in the shop's chosen design (classic, festive, paper, gold or neon), with a printer sound.
3. The person scratches the code strip to reveal the code. At about half scratched the card pops with confetti and a chime.
4. **Later** closes the sheet; **Open wallet** goes to the wallet. A mute button turns the sounds off (remembered on the device). Reduced-motion settings turn off the animations.

**Rules**
- One coupon per person per offer.
- Claiming stops when the coupon's total limit is reached, when it expires, or when the shop ends the offer or switches the coupon off. Coupons already claimed stay valid until they expire.
- Owners and staff can't claim their own shop's coupons.
- A **coupon-only post** (a coupon without an offer photo) works the same way; its card is drawn by the app.

| Situation | What the person sees | Code |
| --- | --- | --- |
| All coupons taken | "All coupons have been claimed." | `COUPON_SOLD_OUT` |
| Already claimed | "You already have this coupon. Find it in your wallet." | `ALREADY_CLAIMED` |
| Offer ended, coupon off or expired | "This coupon can't be claimed right now." | `COUPON_UNAVAILABLE` |
| Own shop | "You can't claim your own shop's coupons." | `OWN_SHOP_COUPON` |

### UC-U16 Use the coupon wallet and redeem in store

**PRD:** U-15, S-13 · **Who:** customer · **Screen:** `/wallet`

1. The wallet has three tabs: **Active**, **Redeemed**, **Expired**.
2. Each active coupon shows its 8-character code and a QR, the offer, the shop's distance and opening hours.
3. At the counter the shop scans the QR or types the code and confirms. The coupon moves to **Redeemed** on every device at once.
4. A second scan of the same coupon fails at the shop with "already redeemed" and the time.

---

## 7. Orders (summary)

Full detail, rules and errors: [SHOP-DELIVERY-SYSTEM.md](SHOP-DELIVERY-SYSTEM.md).

### UC-U17 Order for home delivery

**PRD:** U-16 · **Who:** customer

1. Find a shop that delivers (Home → **Home delivery**, or the shop page's delivery block).
2. Add items to the cart. The cart holds one shop at a time; adding from another shop asks before replacing it.
3. In the cart choose a saved address, add a note, check the subtotal, delivery fee and total.
4. Place the order. Payment is **cash on delivery**.

**Main rules:** the address must be inside the shop's delivery distance; the shop must be open and inside its delivery hours; the subtotal must reach the minimum order; delivery is free above the shop's amount; at most 10 order attempts a day per person (refused attempts count); owners can't order from their own shop.

### UC-U18 Track or cancel an order

**PRD:** U-17 · **Who:** customer · **Screen:** `/orders`

1. **Orders** lists active and past orders, newest first.
2. The order page shows a timeline: placed → accepted → preparing → out for delivery → delivered, or declined / cancelled with the reason.
3. **Cancel** shows only before the shop accepts.

---

## 8. Tokens (summary)

Full detail: [SHOP-APPOINTMENT-SYSTEM.md](SHOP-APPOINTMENT-SYSTEM.md).

### UC-U19 Book a token

**PRD:** U-35, U-36 · **Who:** customer · **Screen:** `/s/<shop>/book`

1. Tap **Book a token** on a shop card or shop page.
2. Pick the doctor, chair or bay (skipped when the shop has one queue), then the day (today up to "Bookings open till …"), then a session with tokens left.
3. Enter the name and phone of whoever is coming (filled in from the profile), log in if needed, tap **Get my token**.
4. The person gets a token number and a **time window** ("Come between 9:45 and 10:30 AM") — never an exact time.

**Main rules:** at most 2 active tokens per person per shop per day and 3 upcoming at one shop; 10 booking tries an hour; owners and staff can't book at their own shop.

### UC-U20 See and cancel my tokens

**PRD:** U-37 · **Who:** customer · **Screen:** `/appointments`

1. **Upcoming** (soonest first) and **Past** (newest first).
2. Each token shows the shop, the doctor/chair/bay, the day, the window and the status (waiting for the shop, confirmed, completed, missed, cancelled, not accepted).
3. **Cancel** works until the token's time.

---

## 9. Events (summary)

Full detail: [USER-EVENTS-LISTING.md](USER-EVENTS-LISTING.md).

### UC-U21 Browse, like, share, post and report events

**PRD:** U-30 – U-33

- **Events** tab: live events inside the radius, Popular first (likes, nearness, freshness; no Premium boost), searchable by title or place.
- Any customer or owner (not staff) can post an event with 1 to 3 photos and pay once; it goes live when the payment is verified and shows until it ends.
- Reports never hide an event by themselves; a manager decides.

---

## 10. Videos and creators

### UC-U22 Watch videos

**PRD:** U-24, CR-11 · **Who:** anyone · **Screen:** `/videos`

1. The **Videos** tab lists YouTube Shorts posted inside the radius, 20 at a time.
2. Each card: thumbnail, title, the poster or creator's name, the YouTube channel, the place and distance; creators carry a **Creator** badge, and a paid reel a "Paid partnership" label with the shop's name.
3. Tapping plays the Short inside Adsapp (YouTube's privacy-enhanced player, loaded only on tap).
4. Order: **Nearest** first; once creator codes are switched on, **Popular** by creator points (`(points + 1) × nearness × freshness`, at most 2 reels of one creator per page of 20). Nearest and Newest stay available.
5. A shop page also lists the videos tagged to that shop.

### UC-U23 Post a video

**PRD:** U-25, CR-05 · **Who:** customer or owner (not staff) · **Screen:** `/videos/new`

1. Paste a YouTube Shorts, watch or youtu.be link. Adsapp checks it with YouTube and shows a preview (thumbnail, title, channel).
2. Choose where it was made: current GPS, a place search or a map pin, anywhere in India.
3. Optionally tag a live shop and add a caption (up to 200 characters). Creators tick **Paid partnership** when they were paid or given anything.
4. Post. The video is live at once.

**Rules**
- YouTube only; Adsapp never hosts video files. Each YouTube video can be posted once on Adsapp.
- No daily cap; an anti-abuse limit of 20 posts an hour.
- **With the creator programme on**, only approved creators post, and only videos from their approved channel. Shop owners post shop videos from the dashboard.
- A video tagged to the poster's own shop counts as a shop video and uses the package's video limit.

| Situation | What the person sees | Code |
| --- | --- | --- |
| Not a YouTube link | "Paste a YouTube Shorts link (youtube.com/shorts/… or youtu.be/…)." | `VIDEO_LINK_INVALID` |
| Private, deleted or can't be embedded | "YouTube says this video is private, removed or can't be shown on other sites." | `VIDEO_UNAVAILABLE` |
| Someone already posted this video | "This video is already on Adsapp." | `VIDEO_ALREADY_POSTED` |
| A manager stopped this account from posting | "Adsapp stopped this account from posting videos. Contact support." | `VIDEO_POSTING_BLOCKED` |
| Creator programme on and the person isn't a creator | "This is for approved Adsapp creators." | `CREATOR_REQUIRED` |
| The video isn't from the creator's approved channel | "Post videos from your approved channel (@handle)." | `VIDEO_NOT_FROM_CHANNEL` |

### UC-U24 My videos

**PRD:** U-26 · **Screen:** `/videos/mine`

The poster sees each video's status — **live**, **hidden by Adsapp**, **removed by Adsapp**, **unavailable on YouTube** — can edit the caption, place, shop tag and Paid partnership tick (not the link), and can delete it. An hourly job re-checks videos with YouTube: a deleted or private video becomes *unavailable*, and live again if it comes back.

### UC-U25 Apply to become a creator

**PRD:** CR-01, CR-15 · **Who:** customer accounts only · **Screen:** `/creator` · **Needs:** the creator programme switched on

1. Tap **Become a creator** (Home shortcut or profile).
2. Fill in: YouTube channel link (`youtube.com/@handle`), subscriber count, 1 to 3 YouTube Studio screenshots showing the count (kept private), home PIN code, 1 to 3 categories, a bio (up to 300 characters), and accept the creator terms.
3. The application waits for a manager; the applicant sees **pending** and can withdraw it.
4. The manager checks the screenshots against the public channel and approves or rejects with a reason. The applicant is told in-app and by email.

**Rules**
- At least the minimum subscribers (admin setting, 1,000 by default) (`CREATOR_MIN_SUBSCRIBERS`).
- One pending application at a time. After a rejection, wait 30 days (`CREATOR_REAPPLY_WAIT`). A blocked person can't apply (`CREATOR_BLOCKED`). One creator per channel (`CHANNEL_ALREADY_CREATOR`).
- Shop owners, staff and admins can't apply.

### UC-U26 Use the creator dashboard

**PRD:** CR-03, CR-06, CR-13 · **Who:** approved creators · **Screen:** `/creator`

- **My code:** a code like `ADHI-25-W` (first name, a number, the weekday letter of approval) with Copy, and the sign-up link `/c/<code>` with Share (shown only while creator codes are switched on).
- **Points and rank:** points = new users who joined with the code and got their coins in the last 30 days; rank among creators in the same district; sign-ups today, last 30 days, total and waiting for a phone; a daily chart (7, 30, 90 days).
- **My reels:** post, edit, delete.
- **Creator profile:** bio, home PIN code, categories (the channel changes only through support).
- **Reel requests** (when switched on): open requests from live shops inside the chosen radius, nearest first, with **Call** and **WhatsApp** buttons. The deal is between the shop and the creator; Adsapp takes no part. Views and taps are counted once a day per creator.
- The public creator page `/creators/<id>` shows the bio, categories and live reels.

### UC-U27 Join with a creator code and collect coins

**PRD:** CR-07 – CR-09 · **Who:** new customer accounts · **Screens:** `/c/<code>`, `/profile/coins`

1. A viewer opens a creator's link `/c/ADHI-25-W` (the page shows the creator's name and the coins it gives), logs in or signs up, and the code is applied. Or a new user types the code on the **Coins** page within 7 days of creating the account.
2. Case, spaces and hyphens don't matter (`adhi25w` works).
3. **10 coins** (worth ₹1) are added once the account has a phone verified by a WhatsApp code: at once for a phone sign-up; for an email or Google sign-up, when a phone is added (the Coins page says "Add your phone number to get your 10 coins").
4. The Coins page shows the balance, its rupee value and every change.

**Rules**
- Only new customer accounts, once, within 7 days of sign-up. Never one's own code.
- One bonus per phone number ever, even after the account is deleted and made again.
- Coins can't be bought, sold, transferred or cashed out; spending is not decided yet.

| Situation | What the person sees | Code |
| --- | --- | --- |
| Unknown, switched-off or replaced code, or a revoked creator | "That creator code isn't valid." | `CODE_INVALID` |
| The account already used a code, or the phone already had a bonus | "This account already used a creator code." | `CODE_ALREADY_USED` |
| More than 7 days after sign-up | "Creator codes are only for new accounts." | `CODE_WINDOW_CLOSED` |
| 10 wrong codes in an hour | "Too many wrong codes. Try again in N." | `CODE_ENTRY_LOCKED` |
| A shop account | "Creator codes are for customer accounts, not shop accounts." | `FORBIDDEN` |

---

## 11. Account

### UC-U28 Manage my profile and contacts

**PRD:** U-18 · **Screen:** `/profile`

1. Change the name; switch offer notifications on or off.
2. Add or change the phone or email: a code goes to the **new** phone (WhatsApp) or email; typing it replaces the old contact.

| Situation | What the person sees | Code |
| --- | --- | --- |
| The phone belongs to another account | "This number belongs to another Adsapp account." | `PHONE_IN_USE` |
| The email belongs to another account | "This email belongs to another Adsapp account." | `EMAIL_IN_USE` |

### UC-U29 Manage saved locations

**PRD:** U-18 · **Screen:** `/profile/locations`

1. Add a location: a label (Home, Work …), a map pin, and the address — house or street, area, landmark, PIN code.
2. One is the default (the first one saved). Edit, change the default or delete.
3. Saved locations are used to browse nearby and as delivery addresses.

**Rules:** at most 10 ("You can save up to 10 locations. Delete one to add another.", `LOCATION_LIMIT_REACHED`). For delivery the location needs a house or street and an area ("Add the address line and area to this location first.", `ADDRESS_INCOMPLETE`).

### UC-U30 Report a shop, offer, coupon, item, video or event

**PRD:** U-20a, U-27, U-33 · **Who:** customer

1. Tap **Report** and pick a reason; add a note (needed for "Other") and, for shops, an optional photo.
2. The person sees "Thanks, our team will check" and is told the outcome later.

| Target | Reasons |
| --- | --- |
| Shop, offer, coupon, item | Fake shop · Shop not at this location · Offer or coupon not honoured · Banned or wrong items · Offensive · Duplicate · Other |
| Event | Offensive or adult · Fake or misleading · Spam · Wrong place or date · Other |
| Video | Offensive or adult · Spam or misleading · Wrong location · Not my video · Copyright · Other |
| Reel request (creators) | Fake or misleading · Spam · Unsafe or illegal work · Other |

**Rules**
- A report never pauses, hides or removes anything by itself. Every report goes to the managers' queue; the 3rd different reporter alerts the managers; a manager decides.
- One report per person per shop every 30 days; one per person per event or video.
- 3 dismissed reports in 90 days take the report option away ("You can't send reports any more.", `REPORTING_DISABLED`). Reporting the same thing again too soon: "You already reported this recently. Our team is checking it." (`ALREADY_REPORTED`).

### UC-U31 Get help

**PRD:** A-14 (user side) · **Screen:** `/help`

1. Raise a ticket with a subject and message.
2. See the team's replies; add a message (this re-opens a resolved ticket).

### UC-U32 Delete my account

**PRD:** U-20 · **Screen:** `/profile/delete`

1. Ask for a code to the account's own phone or email; type it to confirm.
2. The person is logged out everywhere.

**What deletion removes:** name, phone, email, Google link, follows, likes (counts go down), videos, events (their payments are kept for GST), saved locations, notifications, unused coupons, upcoming tokens (cancelled), creator profile, coins; the address and phone copied on past orders are cleared. Shops' counts stay right.

**Rule:** a shop owner can't delete their account while the shop exists ("You can't delete your account while you have a shop. Contact support.", `ACCOUNT_DELETE_BLOCKED`).

---

## 12. Limits at a glance

| Limit | Value |
| --- | --- |
| Radius | 1, 3, 5, 10, 20 or 30 km (default 5) |
| Feed page | 20 posts |
| Search text | 2 to 60 characters |
| Login codes | 5 minutes, 5 tries, 3 per 10 minutes, 10 a day; 10 wrong in an hour locks for the hour |
| Likes | 60 a minute |
| Coupons | 1 per person per offer |
| Orders | 10 attempts a day; total up to ₹5,00,000; up to 50 lines, 20 of each item |
| Tokens | 2 active per shop per day; 3 upcoming per shop; 10 bookings an hour |
| Event drafts | 10 a day |
| Videos | 20 posts an hour; caption 200 characters |
| Saved locations | 10 |
| Reports | 1 per shop per 30 days; 1 per event or video |
| Creator code entry | Within 7 days of sign-up; 10 wrong an hour locks entry |
