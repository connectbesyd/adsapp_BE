# Test story: a week of Adsapp in Kochi

Thirteen characters (three shop owners, three staff, five customers, a food vlogger and you as the Adsapp team) use Adsapp over a few days in Kakkanad and Edappally. Each chapter is one part of their week. Each step says who acts, what to do and what should happen.

Checked against the code on 11 December 2026. The use-case IDs in brackets (UC-S04, UC-AP10 …) point to the detailed docs in this folder ([README](README.md)), which list every rule and message.

**How to use it**

- Do the chapters in order. Later chapters use the shops, items, tokens and coupons made earlier.
- "Day 1", "Day 2" … are days of your test, not calendar dates. Steps that depend on the time of day say so.
- Messages in quotes are the app's wording. Different wording with the same meaning is a copy issue, not a broken rule: note it separately.
- When a step fails, note the step number, what you saw, the time and the browser, with a screenshot.

---

## 0. Before you start

### 0.1 Run everything

| Part | Address | Started with |
| --- | --- | --- |
| Postgres, Valkey, file storage, Mailpit | Mailpit (email codes and emails) at http://localhost:8025 | `pnpm infra:up` in `addsapp_BE` |
| API | http://localhost:4001 | `pnpm --filter api dev` in `addsapp_BE` |
| Worker | — | `pnpm --filter api dev:worker` in `addsapp_BE` |
| Web app (customers and shop dashboard) | http://localhost:3100 | `pnpm dev:web` in `addsapp_FE` |
| Admin panel | http://localhost:3101 | `pnpm dev:admin` in `addsapp_FE` |

**The worker must run.** Without it photos don't upload, shops never go live, and follower alerts, WhatsApp order messages, token jobs, package expiry and insights all stop.

### 0.2 Change these settings in `addsapp_BE/.env`

```env
# The cast's phones accept code 123456 and get no WhatsApp message (never works in production)
OTP_TEST_PHONES=9000000001,9000000002,9000000003,9000000011,9000000012,9000000013,9000000021,9000000022,9000000023,9000000024,9000000025,9000000026
OTP_TEST_CODE=123456

# Shops go live 2 minutes after publishing instead of 60
SHOP_GO_LIVE_DELAY_MINUTES=2

# Only for paying for events (chapter 9): Razorpay TEST-mode keys, all three or none
RAZORPAY_KEY_ID=rzp_test_...
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...
```

- Keep `WHATSAPP_ENABLED=false`. WhatsApp messages are then written to the console instead of being sent.
- Restart the API and the worker after changing `.env`.
- Razorpay can't reach a local webhook. Payments finish through the browser's check after paying, which is enough here. In test mode, pay by UPI with `success@razorpay` (or `failure@razorpay` for a failed payment).

### 0.3 Check the data

- **PIN codes:** `select count(*) from pincodes;` (Postgres on port 5434) should be in the thousands; the full India Post list was imported on 10 Dec 2026. The story's PIN codes 682030 (Kakkanad) and 682024 (Edappally) are also in the 5 seed PIN codes.
- **Numbers already in use:** 9000000001–9000000003 belong to older local test accounts (Ravi's shop, Asha, a customer). The cast doesn't use them.
- **Older shops and events nearby:** the expected results list exactly which shops appear. Live shops from earlier tests near Kakkanad would show up as extra rows. On the machine this was written on there are two: **Ravi Fancy Store** (delivery on) and **QA-TEST Owner Shop**, both under 1 km from Arjun, plus 5 live events. Pause such shops in step 0.4 and restore them after testing. Find them with `select name, status, pincode from shops where status = 'live';`.
- **Super admin:** the account exists (`pnpm admin:create`).

### 0.4 Prepare Adsapp as the super admin (before Day 1)

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 0.1 | You | Log in at http://localhost:3101: email and password, then the email code from Mailpit. | The admin panel opens. |
| 0.2 | You | **Packages & settings** (`/plans`) → Platform settings → "Price per event (₹, excl. GST; 0 = not on sale)" = **99**. Leave "An event ends within (days)" at 30. Save. | Saved. |
| 0.3 | You | Leave every package price at ₹0. | Shops can't buy packages. You give them in the story (Subscriptions → **Give a plan**). |
| 0.4 | You | Admin → **Shops** → each older live shop near Kakkanad (0.3) → Pause, reason "Paused during the test story". Optionally pause older live events in Moderation → Events. | They disappear from the web app within a minute. |

### 0.5 Browsers, locations and photos

- **One browser profile per character** (Chrome profiles, or different browsers). A login is a cookie, so one browser holds one customer or owner login. Use a private window only for quick "stranger" checks such as opening a shared link.
- **Location:** Chrome DevTools → ⋮ → More tools → **Sensors** → Location → enter the latitude and longitude from the cast table, then reload. Or refuse the location prompt and type the area or PIN code, or drop a pin.
- **Map view** needs `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` in the web app's env. Without it, use the list view.
- **Photos to have ready:** a square logo (at least 128 px), 2–3 shop photos, 6 offer photos, 3 event photos and one 1600 × 600 banner image. JPG, PNG or WebP under 10 MB. Also a text file renamed to `.jpg`.

### 0.6 Time of day (India time)

- **Chapter 7 (orders)** must run between 10:00 and 20:00, Malabar Bakes' delivery hours.
- **Steps 6.15–6.22** need the clinic's Vaccination counter session (08:00–20:00) running. Steps 6.19–6.22 also need to happen before 20:30.
- The doctors work Monday to Saturday. **Clinic day 1** is the next Monday–Saturday after today; **Clinic day 2** is the one after that; **Clinic day 3** the one after that.

---

## 1. The cast

### People

| Character | Who they are | Logs in with | Location (lat, lng) | What they test |
| --- | --- | --- | --- | --- |
| **Thomas Kurian**, 52 | Owner of Kurian Family Clinic | Phone 9000000011, email thomas.kurian@example.com | The clinic | Sign-up, wizard, token set-up, staff, own-shop rules |
| **Bindu** | Receptionist at the clinic | Staff login made by Thomas, on no queue | — | Token board for every queue |
| **Dr. Anil Varghese** | General physician at the clinic | Staff login tied to his own queue | — | A doctor's own board |
| **Shabana Rahim**, 38 | Owner of Malabar Bakes | Phone 9000000012, email shabana.bakes@example.com | The bakery | Delivery, items, CSV import, WhatsApp alerts, Premium, banner, shop event |
| **Kannan** | Packs orders at Malabar Bakes | Staff login made by Shabana | — | Orders board |
| **Rani Joseph**, 34 | Owner of Rani's Boutique | Phone 9000000013, email rani.boutique@example.com | The boutique | Free package, then Basic, offers, coupon-only post, redeeming, a package running out |
| **Arjun Nair**, 22 | College student | Phone 9000000021 | 10.0150, 76.3400 (Kakkanad) | Browsing as a guest, radius, banners, likes, follows, coupons, reports |
| **Lakshmi Menon**, 58 | Retired teacher | Email lakshmi.menon@example.com; no phone on her account | 10.0230, 76.3080 (Edappally) | Email login, tokens for herself and her husband, an order with a typed phone, deleting her account |
| **Nikhil Varma**, 29 | Software engineer; laptop with no GPS | Phone 9000000023 | Office 10.0107, 76.3633 (Infopark); home 10.0300, 76.3170 (Edappally) | Every order rule and error, the 10 attempts a day |
| **Anjali Das**, 26 | Runs a Christmas flea market | Phone 9000000024 | 10.0180, 76.3350 (the venue) | Paid event: draft, payment, live, locked edits, reports, delete |
| **Vishnu Prasad**, 27 (optional) | Food vlogger with a real YouTube channel | Phone 9000000025 | Kakkanad | Creator programme |
| **Fathima** (optional) | Watches Vishnu's videos; new to Adsapp | Phone 9000000026 | Kakkanad | Joining with a creator code |
| **You** | Super admin, also acting as the manager | Admin panel | — | Packages, settings, banner review, moderation |

### Shops

| Shop | Owner | Category | Pin (lat, lng) | PIN code | Opening hours | Package in the story |
| --- | --- | --- | --- | --- | --- | --- |
| Kurian Family Clinic | Thomas | Pharmacy & Health | 10.0159, 76.3419 | 682030 | Every day 08:00–21:00 | Basic + Appointments, given for 30 days |
| Malabar Bakes | Shabana | Bakery & Sweets | 10.0261, 76.3125 | 682024 | Every day 08:00–21:00 | Premium + Appointments + Delivery, given for 30 days; bookings stay off |
| Rani's Boutique | Rani | Fashion & Clothing | 10.0125, 76.3460 | 682030 | Every day 10:00–20:00 | Free, then Basic for 1 day, then Basic for 30 days |

Malabar Bakes takes Premium + Appointments + Delivery because Premium + Delivery alone isn't one of the 10 packages.

### Distances (km, straight line)

| From | Kurian Family Clinic | Malabar Bakes | Rani's Boutique | Flea market |
| --- | --- | --- | --- | --- |
| Arjun | 0.23 | 3.25 | 0.71 | 0.64 |
| Lakshmi | 3.80 | 0.60 | 4.32 | 3.01 |
| Nikhil, office | 2.41 | **5.82** | 1.90 | 3.20 |
| Nikhil, home | 3.15 | 0.66 | 3.72 | 2.38 |

Malabar Bakes delivers up to 5 km: Nikhil's office is outside; his home and Lakshmi's home are inside.

---

## 2. Day 1 morning: three shops join

*Thomas has run his family clinic for twenty years. Shabana's plum cakes sell out every December. Rani opened her boutique in March. All three sign up the same morning.*

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 2.1 | Thomas | Open http://localhost:3100/shop/signup. Phone 9000000011 → code 123456. Email thomas.kurian@example.com → code from Mailpit. Accept the terms. | The owner account is made and the shop wizard opens. [UC-S01] |
| 2.2 | Thomas | In a private window, start sign-up again with 9000000011. | "This is already registered on Adsapp. Log in instead." No code is sent. [UC-S01] |
| 2.3 | Thomas | Wizard → Basics: "Kurian Family Clinic", category Pharmacy & Health, description "Family clinic: ENT, general physician and vaccinations.", logo. | Saved; the Location step opens. [UC-S03] |
| 2.4 | Thomas | Location: pin 10.0159, 76.3419; address "Seaport–Airport Road, Kakkanad"; PIN code **999999**. | "Unknown PIN code" on the PIN code field. |
| 2.5 | Thomas | PIN code 682030. Skip Photos. Timings: every day 08:00–21:00. The WhatsApp number is already filled in from his phone. | Each step saves. The preview shows the category's picture instead of photos. |
| 2.6 | Thomas | On the preview, accept the shop terms and tap **Publish my shop**. | Status **Going live**: "Your shop goes live at [time]", 2 minutes ahead, with a countdown. [UC-S04] |
| 2.7 | Arjun | As a guest at his location, look for the clinic under Shops. | Not listed. |
| 2.8 | Thomas | Wait 2 minutes and reload Home. | Status **Live**. Bell and email (Mailpit): "Your shop Kurian Family Clinic is live on Adsapp! Add your first offer." Within a minute Arjun sees the clinic, 0.2 km away. [UC-S04, S05] |
| 2.9 | Shabana | Sign up with 9000000012 and shabana.bakes@example.com. Wizard: "Malabar Bakes", Bakery & Sweets, pin 10.0261, 76.3125, "Near Edappally Junction", PIN 682024, hours every day 08:00–21:00. Photos: logo, shop front, banner, 2 more. Also try the text file renamed to `.jpg`. | The fake photo is refused with the server's reason (not a picture). The real ones show on the preview. [UC-S03] |
| 2.10 | Shabana | Publish my shop; wait 2 minutes. | Live, with the same "is live" email. |
| 2.11 | Rani | Sign up with 9000000013 and rani.boutique@example.com. Wizard: "Rani's Boutique", Fashion & Clothing, pin 10.0125, 76.3460, "Kakkanad", PIN 682030, hours every day 10:00–20:00, two photos. Publish; wait 2 minutes. | Live, on the Free package. |
| 2.12 | You | Admin → **Subscriptions** → **Give a plan**: find "Kurian Family Clinic", package **Basic + Appointments**, Days 30, Reason "Test story". **Give it**. | The grant is listed. Thomas gets "Basic + Appointments package active" and "Appointments active" in the bell, and one email with both. [UC-S07] |
| 2.13 | You | Give a plan: "Malabar Bakes", **Premium + Appointments + Delivery**, 30 days. | Shabana gets "Premium + Appointments + Delivery package active", "Delivery active" and "Appointments active". |
| 2.14 | Rani | Offers & coupons → New offer: a title, a photo, 10% off, dates. Save. | "Your package allows 0 live offers. Choose a bigger package to add more." Nothing is saved. [UC-S09] |
| 2.15 | Rani | Plan & billing. | Free, with its limits. The other packages are listed without a Pay button (their price is ₹0, so they can't be bought). |
| 2.16 | Rani | Insights. | Visitors and followers only (Free). [UC-S17] |

---

## 3. Day 1: the clinic sets up tokens

*Patients queue outside Kurian Family Clinic from 7 AM. Thomas wants them to book a token and come at their time.*

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 3.1 | Thomas | Appointments → **Sessions & settings**. | It says customers can't book yet, and why. [UC-AP01] |
| 3.2 | Thomas | **Take bookings** on; **Approve bookings automatically** off; Booking window: next 7 days. Save. | The reason is now "No sessions". |
| 3.3 | Thomas | Add a queue: "Dr. Meera Nair", line "ENT · MBBS, MS". Sessions Monday–Saturday: 09:00–11:00, 6 minutes per person; 17:00–19:00, 10 minutes. | The screen shows 20 tokens (#1–#20) and 12 tokens (#21–#32). Customers can book. [UC-AP02, AP03] |
| 3.4 | Thomas | Add a Monday session 10:30–12:00 to Dr. Meera. | "Sessions overlap". Remove it. |
| 3.5 | Thomas | Add a queue: "Dr. Anil Varghese", line "General physician". Monday–Saturday 10:00–13:00, 10 minutes. | 18 tokens (#1–#18). |
| 3.6 | Thomas | Add a queue: "Vaccination counter", line "Nurse on duty". **Every day**: 08:00–20:00, 10 minutes; and 20:30–20:50, 10 minutes. | 72 tokens (#1–#72) and 2 tokens (#73–#74). The short evening session is for the "session full" test. |
| 3.7 | Thomas | Add a 4th queue "Physiotherapy". | "Your package allows 3 appointment queues (doctors, chairs or counters). Choose a bigger package to add more." |
| 3.8 | Thomas | **Staff** → **Add staff**: name "Bindu", username "bindu". | A card shows the **Login ID** (like `bindu@kurian-family-clinic`) and a **Temporary password**, once. Note both. [UC-S22] |
| 3.9 | Thomas | Look at Staff again. | "Staff logins on your plan" shows 1 of 1 and **Add staff** is greyed out. |
| 3.10 | You | Packages & settings → package **Basic + Appointments** → "Staff logins" = 2. Save. | Saved. This changes the package for every local shop on it; step 12.1 sets it back. |
| 3.11 | Thomas | Reload Staff. Add staff "Dr. Anil Varghese", username "anil". | His Login ID and temporary password are shown. |
| 3.12 | Thomas | Sessions & settings → Dr. Anil Varghese → **Staff who handle it** → tick Dr. Anil's login. Save. | Saved. [UC-AP04, AP06] |
| 3.13 | Bindu | In her own browser: http://localhost:3100/shop/login → **Staff** tab → her Login ID and temporary password. | "Set a new password to continue." She sets one (8+ characters) and accepts the terms. The dashboard opens with only the staff parts: orders, redeem, offers and coupons, items, token board. [UC-S02] |
| 3.14 | Bindu | Open the token board. | Tabs or columns for all three queues (she is on no queue, so she sees all). [UC-AP09] |
| 3.15 | Dr. Anil | Log in on the Staff tab and set his password. Open the board. | Only "Dr. Anil Varghese". [UC-AP06] |
| 3.16 | Bindu | Log out; log in with a wrong password. | "Wrong login ID or password." |

---

## 4. Day 1: Malabar Bakes gets ready for orders

*Shabana wants Christmas orders delivered across Edappally, and an alert on her phone for each one.*

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 4.1 | Shabana | **Delivery**: Take delivery orders on; distance 5 km; fee ₹30; minimum order ₹200; free delivery above ₹500; time to deliver from 45 to 30 minutes. Save. | "The longest time must be at least the shortest". [UC-D01] |
| 4.2 | Shabana | Time 30–45 minutes; **Set delivery hours** 10:00–20:00. Save. | Saved. Her public page shows the delivery block: up to 5 km, 10:00–20:00, ₹30, minimum ₹200, free above ₹500, 30–45 min, and "delivering now" inside those hours. |
| 4.3 | Shabana | **Items** → add "Plum cake 500 g" ₹450; "Black forest pastry" ₹80, offer price ₹65; "Chicken puffs" ₹25. | Three items. The pastry shows ₹80 struck through and ₹65. [UC-D02] |
| 4.4 | Shabana | Import `bad.csv` (below). | The whole file is refused, with an error on the Kerala halwa row (the offer price must be below the price). No item is added. [UC-D03] |
| 4.5 | Shabana | Import `good.csv` (below). | 5 items added, 8 in all. Veg cutlet is out of stock. |
| 4.6 | Shabana | **WhatsApp alerts**: alert number 9000000012 → send the code → type 123456. | Verified. "Send me order alerts on WhatsApp" is on. Credits: 100 this month from the package, 0 bought. [UC-D05] |
| 4.7 | Shabana | Staff → add "Kannan", username "kannan". Kannan logs in from his own browser and sets his password. | Kannan sees only the staff parts (no Delivery, WhatsApp, billing, staff, banners or videos). |
| 4.8 | Shabana | **New offer**: "Christmas plum cake – 15% off", 2 photos, 15% off, terms "One cake per coupon. While stocks last.", valid from now for 20 days, linked item Plum cake 500 g, coupon design **Festive**. Save. | Saved as a **Draft**. [UC-S09] |
| 4.9 | Shabana | On the draft, switch the coupon on: 50 coupons, expiry = the offer's end. **Publish**. | Live. Plan & billing: 1 of 80 live offers, 1 of 3 coupons. [UC-S10, S11] |
| 4.10 | Shabana | **Area banners** → new banner: the 1600 × 600 image, linked to the plum cake offer, 7 days. | Status "waiting for review". [UC-S18] |
| 4.11 | You | Admin → **Banners** → the Malabar Bakes banner → Approve. | Approved; Shabana is told. |
| 4.12 | Shabana | Leave Appointments bookings off. Open her public shop page. | No "Book a token" button. The delivery block and the items show. |

**bad.csv**

```csv
name,price,offer_price,category,description,in_stock
Kerala halwa 500 g,220,220,Sweets,Black halwa with cashews,yes
Banana chips 250 g,120,,Snacks,Fried in coconut oil,yes
```

**good.csv**

```csv
name,price,offer_price,category,description,in_stock
Kerala halwa 500 g,220,,Sweets,Black halwa with cashews,yes
Banana chips 250 g,120,,Snacks,Fried in coconut oil,yes
Rich fruit cake 1 kg,850,799,Cakes,Soaked fruit cake for Christmas,yes
Cream bun,30,,Snacks,,yes
Veg cutlet,20,,Snacks,,no
```

---

## 5. Day 1 afternoon: Arjun explores

*Arjun has a free hour between classes and opens Adsapp without an account.*

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 5.1 | Arjun | As a guest (Sensors 10.0150, 76.3400), open http://localhost:3100 and allow the location. The radius stays at 5 km. | Home: the Malabar Bakes banner and the plum cake offer. Shops (list): Kurian Family Clinic 0.2 km, Rani's Boutique 0.7 km, Malabar Bakes 3.3 km, nearest first. [UC-U01, U05–U07] |
| 5.2 | Arjun | Radius 3 km. | Malabar Bakes and its offer disappear (3.25 km). [UC-U02] |
| 5.3 | Arjun | Radius 1 km. | Only the clinic and the boutique. **The Malabar Bakes banner still shows:** banners reach 10 km beyond the circle (admin setting). |
| 5.4 | Arjun | Radius 5 km. Shops → filter **Book a token**, then **Home delivery**. | Book a token: only the clinic. Home delivery: only Malabar Bakes. |
| 5.5 | Arjun | Look for places on Home. | No "places near you": a place needs 10 live shops (admin setting). [UC-U03] |
| 5.6 | Arjun | Search "plum", then "kurti". | "plum": the plum cake offer and the Malabar Bakes item. "kurti": nothing yet. [UC-U08] |
| 5.7 | Arjun | Open the plum cake offer and tap **Like**. | The login sheet opens. Phone 9000000021 → 123456 → he is back on the offer, liked, count 1. [UC-U04, U11] |
| 5.8 | Arjun | Tap Like again, then again. | 0, then 1. Never 2. |
| 5.9 | Arjun | **Get coupon** on the plum cake offer. | The dispenser prints a coupon in the Festive design with a printer sound. Scratching the strip shows an 8-character code; at about half, confetti and a chime. **Open wallet**: the coupon under Active with code and QR. [UC-U15, U16] |
| 5.10 | Arjun | Reload the offer and try to get the coupon again. | It is already in his wallet ("You already have this coupon. Find it in your wallet."). |
| 5.11 | Arjun | Share → Copy link. Open the link in a private window. | The offer page with its cover photo, no login needed. No share count anywhere. [UC-U10, U12] |
| 5.12 | Arjun | Open Rani's Boutique → **Follow**. | Following; the boutique has 1 follower. [UC-U13] |
| 5.13 | Shabana | In her owner browser, open her own plum cake offer → Get coupon. | "You can't claim your own shop's coupons." |

---

## 6. Day 2: tokens at the clinic

*Lakshmi's husband Gopalan has had an earache for a week. She books Dr. Meera for both of them.*

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 6.1 | Lakshmi | On her laptop, refuse the location prompt and type "Edappally" (or Sensors 10.0230, 76.3080). Radius 3 km → Shops. | The clinic isn't listed (3.8 km); Malabar Bakes is (0.6 km). At 5 km the clinic appears. |
| 6.2 | Lakshmi | Open Kurian Family Clinic → **Book a token**. Login sheet → Email → lakshmi.menon@example.com. Type 000000. | "Wrong code. 4 tries left." [UC-U04] |
| 6.3 | Lakshmi | Tap Resend at once. | Resend waits 30 seconds. |
| 6.4 | Lakshmi | Type the right code from Mailpit. | Logged in, back on the booking screen. |
| 6.5 | Lakshmi | Doctor: Dr. Meera Nair → Clinic day 1 → 09:00–11:00 → name "Lakshmi Menon", phone 9000000022 → Book. | Token **#1**, "come between 9:00–9:15 AM", **Waiting for the shop**. Bell: "Token #1 booked — Kurian Family Clinic will confirm it". [UC-AP07] |
| 6.6 | Lakshmi | Book again: "Gopalan Menon", same doctor, same session. | Token **#2**, 9:00–9:30 AM, waiting. |
| 6.7 | Lakshmi | Try a third token on Clinic day 1 (Dr. Anil). | "You can hold 2 tokens at this shop on one day." |
| 6.8 | Lakshmi | Book Dr. Anil Varghese on Clinic day 2, 10:00–13:00, for herself. | Token #1, 10:00–10:15 AM, waiting. |
| 6.9 | Lakshmi | Try one more token at the clinic on any other day. | "You already hold 3 upcoming tokens here. Cancel one to book another." |
| 6.10 | Bindu | Token board → Next day to Clinic day 1. | Menu badge: 3 waiting. Dr. Meera's 09:00 session lists #1 Lakshmi Menon (9:00) and #2 Gopalan Menon (9:06), Online, Waiting. [UC-AP09] |
| 6.11 | Bindu | Approve #1 and #2. | Lakshmi gets "Token #1 confirmed" and "Token #2 confirmed". The tokens show no Done or Didn't come buttons (their session hasn't started). [UC-AP10, AP12] |
| 6.12 | Dr. Anil | His board, Clinic day 2. | Lakshmi's #1, waiting. No Dr. Meera tokens. |
| 6.13 | Lakshmi | My tokens → the Dr. Anil token → Cancel, reason "Feeling better". | Cancelled. Thomas, Bindu and Dr. Anil get "Token #1 cancelled — Lakshmi Menon cancelled: Feeling better". [UC-AP08] |
| 6.14 | Thomas | In his owner browser, open his clinic's public page → Book a token → try to book. | "You can't book a token at your own shop." |
| 6.15 | Arjun | **(08:00–20:00)** Book the Vaccination counter for today. | The lowest number whose time hasn't passed. Example: at 15:42 that is #48, planned 15:50, shown as 3:30–4:15 PM. Waiting. |
| 6.16 | Everyone | Don't approve Arjun's token. Wait until its planned time plus 5 minutes. | Cancelled by Adsapp. Arjun's bell: "Token #48 cancelled", "Kurian Family Clinic didn't confirm it in time." [UC-AP10] |
| 6.17 | Nikhil | Log in (9000000023) and book the Vaccination counter for today. Bindu approves it. | Confirmed. On the board it has **Done** and **Didn't come** (the session has started). Bindu taps Done: Nikhil's token is **Completed** under Past. |
| 6.18 | Bindu | **Add walk-in** on today's 08:00–20:00 session: "Joseph", no phone. Then tap Didn't come. | Confirmed at once with the lowest free number, marked Walk-in ("Walk-ins are confirmed at once."). Then **Didn't come**. [UC-AP11, AP12] |
| 6.19 | Arjun, Nikhil | **(before 20:30)** Each book today's 20:30–20:50 session. | #73 and #74, waiting. Arjun can book: his cancelled token doesn't count. Nikhil can: his completed one doesn't either. |
| 6.20 | Anjali | Log in (9000000024) and try the same session. | It shows 0 tokens left and can't be booked ("Every token in this session is taken. Pick another session."). |
| 6.21 | Bindu | Add walk-in on the 20:30 session: "Mary". | The session is full, so the board offers an **extra token**: E1, planned after 20:50. Tokens left stays 0. [UC-AP11] |
| 6.22 | Bindu | **Close session** on the 20:30 session, reason "Nurse leaving early today". | #73, #74 and E1 are cancelled. Arjun and Nikhil get "Token #73 cancelled" / "Token #74 cancelled" with the reason. [UC-AP14] |
| 6.23 | Arjun | Book Dr. Meera on Clinic day 2, morning session. | Waiting. |
| 6.24 | Bindu | Dr. Meera → **Close [queue] for the day or leave**: Clinic day 2, **Closed until** Clinic day 3, reason "Dr. Meera is at a conference". | Arjun's token is cancelled with the reason. Customers can't book Dr. Meera on those days. |
| 6.25 | Bindu | **Reopen** Clinic day 2 for Dr. Meera. | Bookable again. Arjun's token stays cancelled. [UC-AP15] |
| 6.26 | Lakshmi | On the morning of Clinic day 1, after 7 AM, open the bell. | "Today: token #1 at Kurian Family Clinic · Dr. Meera Nair — Please come between 9:00–9:15 AM." and the same for #2 (9:00–9:30 AM). Once each. |

---

## 7. Day 2: orders at Malabar Bakes (between 10:00 and 20:00)

*Nikhil wants a plum cake delivered to his flat. Lakshmi wants halwa. Kannan packs the orders.*

**Precondition:** nobody else has placed an order as Nikhil today. Count his **Place order** taps: every tap counts towards the 10 a day, also the refused ones.

| # | Who | Do | Expected | Taps |
| --- | --- | --- | --- | --- |
| 7.1 | Nikhil | On his laptop at the office (Sensors 10.0107, 76.3633, or type "Infopark"). Shops, Home delivery, 5 km. | Malabar Bakes isn't listed (5.8 km). At 10 km it is. [UC-D07] | |
| 7.2 | Nikhil | Open Malabar Bakes. | Delivery block (5 km, 10:00–20:00, ₹30, minimum ₹200, free above ₹500, 30–45 min, delivering now). Pastry ₹65 (₹80 struck), fruit cake ₹799 (₹850 struck). Veg cutlet out of stock, can't be added. | |
| 7.3 | Nikhil | Profile → **Saved locations**: "Office", pin 10.0107, 76.3633, house/street "Infopark Phase 1, Tower 3", area "Kakkanad", PIN 682042. Then "Home", pin 10.0300, 76.3170, house/street and area **left empty**. | Both saved; Office is the default (first saved). [UC-U29] | |
| 7.4 | Nikhil | Add Plum cake × 1 → Cart. | Subtotal ₹450, delivery ₹30, total ₹480, cash on delivery. [UC-D08] | |
| 7.5 | Nikhil | Address Office → **Place order**. | "This address is 5.8 km away; the shop delivers up to 5.0 km." | 1 |
| 7.6 | Nikhil | Address Home → Place order. | "Add the address line and area to this location first." | 2 |
| 7.7 | Nikhil | Edit Home: "Flat 4B, Palm Grove Apartments", area "Edappally", PIN 682024. Cart: remove the cake; add 1 Black forest pastry and 2 Chicken puffs. | ₹115 + ₹30, with "The shop's minimum order is ₹200. Add ₹85 more." | |
| 7.8 | Nikhil | Place order anyway. | "The minimum order is ₹200." | 3 |
| 7.9 | Nikhil | Cart: 1 Plum cake + 2 Chicken puffs, note "Ring the bell twice", address Home. **Place order · ₹500**. | Delivery ₹0 (free at ₹500), total ₹500. The order page opens: "#N", **Placed**. [UC-D09] | 4 |
| 7.10 | Kannan, Shabana | Keep the Orders board open, "Sound for new orders" on. | Within 15 seconds the order is under **New**, with a sound and a menu badge: Nikhil's name and phone, the Home address, items, note, ₹500. [UC-D12] | |
| 7.11 | You | Look at the worker's console. | A `[WhatsApp disabled]` line with the order alert to Shabana's number (order number, shop, customer, phone, address, items, total, note). Shabana's WhatsApp alerts screen: 99 credits left; History shows the alert. [UC-D05, D06] | |
| 7.12 | Kannan | Accept → Preparing → Out for delivery → Delivered. | Nikhil's bell, in order: "Order #N accepted — Malabar Bakes accepted your order.", "being prepared", "on the way", "Order #N delivered — Your order was delivered. Enjoy! Pay ₹500 in cash if you haven't yet." The timeline shows each step's time and who made it. [UC-D10, D13, D14] | |
| 7.13 | Nikhil | New cart: 1 Kerala halwa (₹220 + ₹30). Place order, then **Cancel** with reason "Ordered by mistake". | Cancelled. Shabana and Kannan: "Order #N cancelled — The customer cancelled: Ordered by mistake". [UC-D11] | 5 |
| 7.14 | Nikhil | New cart: 1 Kerala halwa + 1 Banana chips (₹340 + ₹30 = ₹370). Leave the cart open. | | |
| 7.15 | Shabana | Items: Kerala halwa ₹240. | Saved. | |
| 7.16 | Nikhil | Place order. | "Prices changed since you opened the cart. Check the new total." The cart now shows ₹360 + ₹30 = ₹390. | 6 |
| 7.17 | Nikhil | Place order again. | Placed, ₹390. | 7 |
| 7.18 | Kannan | **Reject**, reason "Halwa sold out for today". | Nikhil: "Order #N declined — Malabar Bakes couldn't take your order: Halwa sold out for today". [UC-D13] | |
| 7.19 | Nikhil, Kannan | Nikhil fills a cart: 1 Plum cake + 4 Chicken puffs. Kannan marks Chicken puffs out of stock. Nikhil taps Place order. | "Some items are no longer available. We removed them from your cart." Only the cake is left. | 8 |
| 7.20 | Shabana | Delivery hours: a window that ended earlier today (e.g. 06:00–07:00). | Her page no longer says delivering now. | |
| 7.21 | Nikhil | Place order. | "This shop isn't delivering right now. Try during its delivery hours." | 9 |
| 7.22 | Shabana, Kannan | Delivery hours back to 10:00–20:00. Chicken puffs back in stock. | | |
| 7.23 | Nikhil | Place order (the plum cake). | Placed, ₹480. | 10 |
| 7.24 | Nikhil | Add anything; Place order. | "Too many tries. Try again in N hours." | 11 |
| 7.25 | Lakshmi | Saved location "Home": pin 10.0230, 76.3080, "Gita Bhavan, 12th Cross Road", area "Edappally", PIN 682024. Cart: Kerala halwa ₹240 + Banana chips ₹120. | ₹360 + ₹30 = ₹390. The cart asks for a **Phone number for the shop** ("Your account has no phone."). | |
| 7.26 | Lakshmi | Place order with the phone empty; then type 9000000022 and Place order. | Empty: the field asks for a number (checked in the browser, nothing sent). Then Placed. Kannan sees her name and the typed phone. | |
| 7.27 | Shabana | In her owner browser, add a saved location, put a Malabar Bakes item in the cart and Place order. | "You can't order from your own shop." | |
| 7.28 | Kannan | Orders → **History**. | Today's orders with their final status. [UC-D15] | |

---

## 8. Days 2–3: Rani's Boutique gets a package

*Rani has seen the bakery's banner on every phone in Kakkanad. Adsapp gives her one day of Basic to try it.*

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 8.1 | You | Give a plan: "Rani's Boutique", **Basic**, Days **1**, Reason "Test: one day". Note the time. | Rani gets "Basic package active". Plan & billing: Basic, 0 of 10 live offers, 0 of 3 coupons. |
| 8.2 | Rani | New offer: "Christmas kurti sale – 20% off", 2 photos, 20% off, terms "On kurtis only", valid from now for 20 days, design Classic. Switch the coupon on: 30 coupons. Publish. | Live. Arjun, who follows the boutique, gets a bell alert about the new offer. [UC-S09–S11, U14] |
| 8.3 | Rani | **New coupon** (coupon-only post): "₹200 off on ₹1,500", flat ₹200 off, terms "Minimum bill ₹1,500", 10 days, design Gold. Publish without setting how many coupons. | "Set how many coupons to give before publishing." [UC-S12] |
| 8.4 | Rani | Set 2 coupons. Publish. | Live, drawn as a gold coupon card (no photo). Plan & billing: 2 of 3 coupons. Arjun gets a second alert. |
| 8.5 | Arjun | Get the "₹200 off" coupon. | In his wallet. 1 left. |
| 8.6 | Lakshmi | Get it. | In her wallet. 0 left. |
| 8.7 | Nikhil | Try to get it. | "All coupons have been claimed." |
| 8.8 | Rani | Change the discount to ₹300. Then change only the number of coupons to 5. | Discount: "Someone already claimed this coupon, so the discount, terms and dates are locked." Number of coupons: saved (it can only go up). [UC-S11] |
| 8.9 | Nikhil | Get it now. | Works. |
| 8.10 | Rani | In her owner browser, Get coupon on her own post. | "You can't claim your own shop's coupons." |
| 8.11 | Arjun, Rani | At the counter Arjun opens the "₹200 off" coupon in his wallet. Rani: **Redeem** → scan the QR with the camera (or type the code) → confirm. | Before confirming: the offer, "Arjun" and the validity. After: it is in the last 20 redemptions, and in Arjun's wallet the coupon moves to **Redeemed**. [UC-S13, U16] |
| 8.12 | Rani | Redeem the same code again. | "This coupon was already redeemed." with the time. |
| 8.13 | Rani | Type Arjun's Malabar Bakes coupon code. | "This code isn't a coupon from your shop." |
| 8.14 | Lakshmi | Follow Rani's Boutique, then **Mute** it. | Following, muted. |
| 8.15 | Rani | New offer "New year sarees – 10% off" (1 photo). Publish. Then a 4th: "Dupatta clearance – flat ₹100 off" (1 photo). Publish. | Sarees: Arjun gets the alert (the 3rd today), Lakshmi doesn't (muted). Dupatta: **no alert** for anyone: at most 3 offer alerts a day per shop. [UC-U14] |
| 8.16 | Lakshmi | **Ranking check.** At her location (Edappally), 5 km, Home feed in its normal (Popular) order. | The plum cake offer is **above** the kurti offer. See the scores below. |
| 8.17 | Arjun, Lakshmi, Nikhil, Anjali, Thomas | Each like the kurti offer (5 likes; Thomas likes as an owner of another shop). Lakshmi waits a minute and reloads. | The kurti offer is now **above** the plum cake offer. [UC-U06] |
| 8.18 | Rani | About 24 hours after 8.1 (Day 3), up to 15 minutes later. | The 1-day Basic has ended. Bell and email: "Your Basic package has ended — Your shop is on Free now: offers are paused and staff logins are off until you renew." Her offers leave the feed. Coupons already claimed stay **Active** in Arjun's, Lakshmi's and Nikhil's wallets. [UC-S07] |
| 8.19 | You | Give a plan: "Rani's Boutique", Basic, 30 days. | "Basic package active". The paused offers are live again. |
| 8.20 | Rani | Insights. | All charts now (Basic). Numbers fill in after the next rollup (every 15 minutes). [UC-S17] |

**Ranking check (8.16–8.17).** Score = (likes + 1) × 1/(1 + km/5) × 1/(1 + days/7) × 1.5 for Premium shops.

| Offer, seen from Lakshmi's place | km | Likes | Age | Premium | Score |
| --- | --- | --- | --- | --- | --- |
| Plum cake (Malabar Bakes) | 0.60 | 1 (Arjun, step 5.7) | about 1 day | × 1.5 | about 2.3 |
| Kurti sale (Rani's), before 8.17 | 4.32 | 0 | under a day | – | about 0.5 |
| Kurti sale, after 5 likes | 4.32 | 5 | under a day | – | about 3.0–3.2 |

This holds while the plum cake offer has at most 1 like and Rani's Basic is still on (Day 2). With other numbers, work out the scores with the formula; the higher score must come first. Feeds are cached for 60 seconds.

---

## 9. Day 3: events

*Anjali has run a flea market in Kakkanad every December. This year she posts it on Adsapp. Shabana posts a cake-mixing day.*

**Paying needs the Razorpay test keys** (0.2). Without them there is no pay button and the form says "Online payment isn't switched on yet."; stop after 9.4.

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 9.1 | Anjali | Sensors 10.0180, 76.3350. Events → **Post an event**. | The form shows the price **₹116.82** (₹99 + 18% GST) and that an event can run up to 30 days ahead. [UC-E05] |
| 9.2 | Anjali | Title "Kakkanad Christmas Flea Market"; About "Home bakers, thrift clothes, plants and live music. Free entry."; Starts next Saturday 16:00; Ends 40 days from today. Save draft. | "The event must end in the future and at most 30 days from today." |
| 9.3 | Anjali | Ends next Saturday 15:00. | "The end must be after the start" on Ends. |
| 9.4 | Anjali | Ends next Saturday 21:00. Place: pin 10.0180, 76.3350, place name "Parish Hall Grounds, Kakkanad". 2 photos. **Save draft**. | A **Draft** in My events. Arjun's Events tab doesn't show it. [UC-E07] |
| 9.5 | Anjali | My events → the draft → Pay. In Razorpay's test checkout pay by UPI `success@razorpay`. | **Live** at once. Bell: "Your event is live — "Kakkanad Christmas Flea Market" now shows in the Events feed for people nearby." The GST invoice arrives by email (Mailpit) and is in My events. [UC-E06] |
| 9.6 | Anjali | Edit: start at 17:00. Then change only the title to "Kakkanad Christmas Flea Market 2026". | Start: "This event is paid for, so its date, time and place can't change." Title: saved. [UC-E08] |
| 9.7 | Arjun | Events tab at 1 km. Like the flea market. Share → Copy link; open it in a private window. | The flea market (0.6 km). Like count 1. The event page opens without login, with a Google Maps link. [UC-E01, E02, E04] |
| 9.8 | Shabana | Post an event: "Cake-mixing day at Malabar Bakes", next Saturday 10:00–13:00, at the bakery's pin, 1 photo, tick **Show this event on my shop's page**. **Save and pay ₹116.82**; pay with `success@razorpay`. | Live. It shows on Malabar Bakes' page and in the Events tab. [UC-E03, S21] |
| 9.9 | Kannan | Look for a way to post an event as staff. | None: staff can't post events (the server refuses staff too). |
| 9.10 | Anjali | Make a second draft "Test draft" and pay with `failure@razorpay`. | The payment fails; the event stays a Draft, with no invoice. Delete the draft. |

---

## 10. Day 3: reports and moderation

*Someone tells Arjun the parish hall is booked for a wedding that Saturday. He reports the event. Later, Nikhil says the boutique refused his coupon.*

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 10.1 | Arjun | On the flea market: **Report** → "Wrong place or date", note "The hall is booked for a wedding that day". | "Thanks, our team will check". [UC-E10] |
| 10.2 | Arjun | Report it again, if the app still offers Report. | "You already reported this recently. Our team is checking it." |
| 10.3 | Lakshmi, Nikhil | Lakshmi reports it as Spam. Nikhil reports "Fake or misleading". | Thanks messages. The event **stays live**. Nikhil is the 3rd different reporter, which alerts the managers. |
| 10.4 | You | Admin → **Moderation** → **Events**. | The flea market at the top with 3 reports, their reasons and notes. |
| 10.5 | You | **Pause** it, reason "Checking the venue booking". | Anjali: "Your event was paused by Adsapp" with the reason; no refund. It leaves the Events tab, and Arjun's shared link shows "This isn't available any more." The three reporters are told the outcome. [UC-E11] |
| 10.6 | You | **Restore** it. | Anjali: "Your event is live again". It's back in the Events tab. |
| 10.7 | Arjun | Report three shops: Malabar Bakes ("Fake shop"), Kurian Family Clinic ("Other", note "Testing reports"), Rani's Boutique ("Duplicate"). | "Thanks, our team will check" each time. [UC-U30] |
| 10.8 | You | Admin → Moderation (shops): **dismiss** each of Arjun's three reports. | The shops don't change. Arjun is told each outcome. |
| 10.9 | Arjun | Report the cake-mixing day event. | "You can't send reports any more." (3 dismissed reports in 90 days.) |
| 10.10 | Nikhil | Report Rani's Boutique: "Offer or coupon not honoured", note "Refused my ₹200 coupon". | Thanks message. |
| 10.11 | You | Moderation: **Pause** Rani's Boutique, reason "Checking a coupon complaint". | Rani's status card: **Paused** with the reason, and she is told (bell and email). The shop and its offers leave the app. [SHOP-SIDE §9] |
| 10.12 | You | Restore Rani's Boutique. | Live again; its offers are back. |

---

## 11. Optional: Vishnu the food vlogger (creator programme)

*Vishnu films Kochi street food. He wants his reels shown to people nearby and a code his followers can join with.*

Needs a **real public YouTube channel** with Shorts, and internet access from the API (it checks videos with YouTube).

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 11.1 | You | Packages & settings → creator programme: "Stage 1: applications and creator reels" on; "Minimum subscribers" at or below Vishnu's real count. | Saved. |
| 11.2 | Vishnu | Log in (9000000025) → Creator programme → **Apply**: his channel link (`youtube.com/@handle`), subscriber count, 1–3 YouTube Studio screenshots, home PIN 682030, up to 3 categories, a short bio. | Application **pending**. [UC-U25] |
| 11.3 | You | Admin → **Creators** → his application → open the screenshots → Approve. | Vishnu is told, with his code (like `VISHNU-47-F`: first name, a number, a weekday letter). |
| 11.4 | Vishnu | Videos → Post a video: a Short from his channel, place Kakkanad, tag Malabar Bakes. Then try a Short from someone else's channel. | His Short is live and Arjun sees it under Videos. Someone else's Short is refused (not from his channel). [UC-U23] |
| 11.5 | You | "Stage 2: sign-up codes and coins" on. | Vishnu's dashboard shows his code, his link `/c/<code>`, 0 points and his rank in the district. [UC-U26] |
| 11.6 | Fathima | Open Vishnu's link `/c/<code>` and sign up with 9000000026 (code 123456). | She joins with his code. Her phone is verified, so coins are credited (Profile → Coins). Vishnu's sign-ups go up by 1; his points within 15 minutes. [UC-U27] |
| 11.7 | Fathima | Profile → Coins → enter any creator code again. | "This account already used a creator code." |
| 11.8 | Shabana | Videos → add a Short as a shop video. | Live, tagged to Malabar Bakes (Premium allows 10). [UC-S19] |
| 11.9 | You, Shabana, Vishnu | "Stage 3: reel requests from shops" on. Shabana posts a reel request "Reel of our cake-mixing day". | Vishnu sees it (it's inside his radius), with Call and WhatsApp. [UC-S20] |

---

## 12. Endings

| # | Who | Do | Expected |
| --- | --- | --- | --- |
| 12.1 | You | Packages & settings → **Basic + Appointments** → Staff logins back to 1. | Dr. Anil's login (the newest) is paused, not deleted. When he logs in: "This staff login is paused because the shop's plan has no staff logins." Bindu still works. [UC-S22] |
| 12.2 | Thomas | Profile → Delete account. | "You can't delete your account while you have a shop. Contact support." |
| 12.3 | Thomas | Sessions & settings → delete the Vaccination counter. | If it still has upcoming tokens: "N upcoming tokens still in this queue. Close its days on the token board first; the customers will be told." Once none are left it goes, **archived** (it has past tokens, so its name stays on the history). [UC-AP05] |
| 12.4 | Lakshmi | After Clinic day 1: Profile → **Delete account** → code from Mailpit. | Logged out. The kurti offer loses her like; the boutique loses a follower; her unused coupons expire. Malabar Bakes' order history keeps her order's items and total but no longer her address, phone or note. [UC-U32] |
| 12.5 | Anjali | **Delete** the flea market. | A warning that there is no refund. It leaves the Events tab, and the shared link shows "This isn't available any more." Her payment and invoice stay on record. [UC-E09] |

---

## 13. What this story covers

| Area | Use cases | Steps |
| --- | --- | --- |
| Joining and going live | UC-S01 – S05 | 2.1 – 2.11 |
| Packages | UC-S07 | 2.12 – 2.15, 3.7 – 3.10, 8.1, 8.18 – 8.19, 12.1 |
| Offers and coupons | UC-S09 – S13, UC-U15 – U16 | 2.14, 4.8 – 4.9, 5.9 – 5.13, 8.2 – 8.15 |
| Staff | UC-S02, S22 | 3.8 – 3.16, 4.7, 12.1 |
| Insights and banners | UC-S17, S18, UC-U05 | 2.16, 4.10 – 4.11, 5.3, 8.20 |
| Tokens | UC-AP01 – AP15 | Chapters 3 and 6, 12.3 |
| Delivery and orders | UC-D01 – D05, D07 – D15 | Chapters 4 and 7 |
| Browsing, likes, follows, alerts | UC-U01 – U14 | Chapter 5, 6.1 – 6.4, 8.15 – 8.17 |
| Profile, saved locations, deletion | UC-U28 – U32 | 7.3, 7.25, 10.7 – 10.9, 12.2, 12.4 |
| Events | UC-E01 – E11 | Chapters 9 and 10, 12.5 |
| Creators and videos | UC-U22 – U27, UC-S19 – S20 | Chapter 11 |

**Not covered here** (test separately): Google login; the "are you human" check after many code requests; the code lock after 10 wrong codes in an hour; buying a package or a WhatsApp credit pack through Razorpay (prices are ₹0 locally); a scheduled downgrade; replacing a cart from another shop (needs a second shop that takes orders); offers and coupons ending by date; browser push (not built yet); support tickets.

---

## 14. After testing

- Put `addsapp_BE/.env` back: `SHOP_GO_LIVE_DELAY_MINUTES=60`, `OTP_TEST_PHONES=9000000001,9000000002,9000000003` (or keep the cast for the next run), Razorpay keys as before. Restart the API and the worker.
- Admin → Packages & settings: check "Staff logins" on Basic + Appointments is 1 again (12.1); set the event price and the creator switches the way you want them.
- Admin → Shops: restore the older shops you paused in step 0.4 (and any events you paused).
- For a second run, use new numbers and emails (for example 90000001xx and `thomas.kurian+2@example.com`): one phone or email is one account, and this run's shops stay in the local database.
