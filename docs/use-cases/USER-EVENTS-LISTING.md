# Events — listing, posting and moderation (user side)

How people find local events in Adsapp, and how anyone logged in posts a paid event. Written 11 December 2026 from PRD U-30 – U-33 and A-11b, the server rules (CLAUDE.md rule 16; `packages/shared/src/events.ts`; `apps/api/src/modules/{local-events,billing,moderation}`) and the built screens.

## 1. What it is

- An **event** is a local happening — a fair, a festival sale, a concert, a cake-mixing day, a flea market — with 1 to 3 photos, a place and a start and end time.
- Anyone browsing sees live events nearby in the **Events** tab, without logging in.
- Any logged-in customer or shop owner (not staff) can **post** an event for a one-time fee set by Adsapp. It goes live the moment the payment is verified and shows until it ends.
- Events are not part of any package; any shop, even on Free, can post one.
- Reports never hide an event by themselves; only a manager pauses or removes one.

## 2. Who can do what

| Action | Guest | Customer | Shop owner | Staff | Manager and above |
| --- | --- | --- | --- | --- | --- |
| Browse the Events tab, open event pages, share | ✅ | ✅ | ✅ | – | – |
| Like an event | Login asked | ✅ (not own) | ✅ (not own) | ❌ | – |
| Post, edit, delete own events | Login asked | ✅ | ✅ (can tag own shop) | ❌ | – |
| Report an event | Login asked | ✅ | ✅ | ❌ | – |
| Pause, restore, remove an event; stop a person posting events | – | – | – | – | ✅ (support can only request a removal) |
| Set the event price and the longest an event can run | – | – | – | – | Super admin only |

## 3. Event states

| State | Who sees it | Meaning |
| --- | --- | --- |
| **Draft** | Only the poster | Saved, not paid. Can be changed freely or paid later |
| **Live** | Everyone in the radius | Paid; shows until its end time |
| **Paused** | Poster (with the reason) | Hidden by a manager after checking reports; the end date doesn't move; can be restored |
| **Ended** | Poster | Its end time has passed. Nothing has to run: it simply stops showing |
| **Removed** | Poster (with the reason) | Removed by a manager; can't be edited or brought back |

---

## 4. Finding events

### UC-E01 Browse the Events tab

**PRD:** U-30, U-34 · **Who:** anyone · **Screen:** `/events` (laptop side menu → Events; phones from Home)

1. The tab lists **live events that haven't ended** inside the chosen radius (1, 3, 5, 10, 20 or 30 km), 20 at a time, more on scroll.
2. Each card: the poster's first name (or the tagged shop with its logo), the place name and distance, the date and time, the photos in a 4:5 frame (swipe between up to 3), the title, a heart with the like count, and Share.
3. **Sort by:** Popular (default), Nearest, Newest.
4. **Search events or places:** 2 to 60 characters, matching event titles and place names.
5. New events, likes and changes show within a minute.

**How Popular orders events** — the same score as offers, but with **no Premium boost**, since every event pays the same price:

`score = (likes + 1) × 1/(1 + km/5) × 1/(1 + days/7)`

| Event | Likes | Distance | Live for | Score | Order |
| --- | --- | --- | --- | --- | --- |
| Christmas flea market | 12 | 2 km | 1 day | 13 × 0.71 × 0.88 = 8.1 | 1st |
| Carol night | 20 | 25 km | 3 days | 21 × 0.17 × 0.70 = 2.5 | 2nd |
| Cake-mixing day | 3 | 4 km | today | 4 × 0.56 × 1 = 2.2 | 3rd |
| Street food fest | 0 | 500 m | today | 1 × 0.91 × 1 = 0.9 | 4th |

Many likes can lift a far event (the carol night) over a nearer one, but distance and age pull it down, so it doesn't stay on top on likes alone.

The age counts from when the payment was verified (when it went live), not from the event's date. Ties: nearer first, then newer. Distance runs from the browsing location to the event's place. The five-kilometre and seven-day figures are admin settings.

> Note: an event shows from the moment it is paid until it **ends**, so an event a week away is already listed; the card's date tells people when it happens.

### UC-E02 Open an event page or a shared link

**PRD:** U-19, U-30 · **Who:** anyone · **Screen:** `/events/<id>`

1. The page shows all photos, the title, the description, the start and end date and time, the place name and its map, with a link that opens the place in Google Maps for directions.
2. The poster's first name, or the tagged shop with a link to its page.
3. Like, Share and Report.
4. Shared links open the page directly and show a preview with the first photo and the title.

**Rule:** a link to an event that has ended, or isn't live (draft, paused, removed), shows "This isn't available any more."

### UC-E03 See a shop's events

**Who:** anyone · **Where:** the shop page

A shop page lists the live events its owner tagged to it ("Show this event on my shop's page").

### UC-E04 Like and share an event

**PRD:** U-29, U-19 · **Who:** like: customer or owner; share: anyone

- **Like:** tap the heart or double-tap the photo; tap again to take it back. Login asked for guests. One like per person per event; posters can't like their own events ("You don't have access to this."). Only live events can be liked; taking a like back always works. Likes stay after the event ends.
- **Share:** the phone's share sheet, or WhatsApp and Copy link on laptops. No login, no count.

---

## 5. Posting an event

### UC-E05 Create an event (draft)

**PRD:** U-31 · **Who:** logged-in customer or shop owner (not staff) · **Screen:** `/events/new`

1. Tap **Post an event**. A guest logs in first.
2. Fill in:
   - **Title** (3–80 characters)
   - **About the event** (1–1,000 characters)
   - **Starts** and **Ends** (date and time; the end must be after the start)
   - **The place**: current GPS, a place search or a map pin, anywhere in India, and the place name shown to people (2–120 characters)
   - **1 to 3 photos** (JPG, PNG or WebP; the first is the cover)
   - Owners only: **Show this event on my shop's page**
3. The form shows the price (incl. GST) and the longest an event can run.
4. **Save draft** keeps it as a draft only the poster sees. **Save and pay ₹[price]** saves it and opens the payment at once (UC-E06).

**Rules**
- The event must **end in the future and at most 30 days from now** (admin setting, 1–90). Checked when the draft is saved and again at payment. An event that has already started can be posted as long as it hasn't ended.
- The place must be in India.
- At least one photo, at most three.
- At most 10 new drafts a day per person.
- A person a manager stopped from posting events can't create or pay for one.

| Situation | What the poster sees | Code |
| --- | --- | --- |
| No photo | "Add 1 to 3 photos of the event." | `EVENT_IMAGE_REQUIRED` |
| Ends in the past or too far ahead | "The event must end in the future and at most 30 days from today." | `EVENT_DATES_INVALID` |
| End before start | "The end must be after the start" on the Ends field | `VALIDATION_FAILED` |
| Place outside India | "This place is outside India. Move the pin." | `OUTSIDE_SERVICE_AREA` |
| 11th draft today | "Too many tries. Try again in N hours." | `RATE_LIMITED` |
| Stopped by a manager | "Adsapp stopped this account from posting events. Contact support." | `EVENT_POSTING_BLOCKED` |
| Staff login | Not offered; the server refuses it | `FORBIDDEN` |

### UC-E06 Pay and go live

**PRD:** U-31 · **Who:** the poster · **Where:** Save and pay, or **Pay** on a draft in My events

1. Razorpay Checkout opens with the price incl. GST (UPI or card). It is a one-time payment.
2. After paying, the server checks Razorpay's signature **and** reads the payment back from Razorpay; the browser's word is never trusted.
3. The event becomes **live** at once. The poster gets "Your event is live — "[title]" now shows in the Events feed for people nearby." and a **GST invoice** by email (also in My events).
4. If the poster closes the page right after paying, Razorpay's webhook completes it on the server.

**If the payment went through but the event can't go live** (it ended meanwhile, the account was blocked, or a manager stopped the person from posting), the money is **refunded automatically** and the poster gets "Payment refunded — Your event "[title]" couldn't go live, so ₹[amount] is on its way back to you."

| Situation | What the poster sees | Code |
| --- | --- | --- |
| No event price set, or online payment off on this server | "Online payment isn't switched on yet." (no pay button) | `PAYMENTS_UNAVAILABLE` |
| The event is already paid | "That can't be done to this event in its current state." | `EVENT_STATE_INVALID` |
| Payment can't be confirmed | "We couldn't confirm that payment. You haven't been charged twice." | `PAYMENT_INVALID` |
| Dates no longer valid at payment time | "The event must end in the future and at most 30 days from today." | `EVENT_DATES_INVALID` |

**Price rule:** the price is read from Adsapp's settings at checkout; a new price applies only to events paid after the change. The invoice's place of supply is the state of the PIN code nearest to the event's place.

### UC-E07 My events

**PRD:** U-32 · **Who:** the poster · **Screen:** `/events/mine`, `/events/mine/<id>`

1. Every event the person posted, newest first, with its **state** (draft, live, paused, ended, removed), the manager's reason if paused or removed, the like count, the payment and its GST invoice.
2. Drafts can be paid from here.
3. Each event opens to edit or delete.

### UC-E08 Edit an event

**PRD:** U-32 · **Who:** the poster

| State | What can change |
| --- | --- |
| Draft | Everything (dates re-checked) |
| Live, paused or ended (paid) | Title, description, photos (still 1 to 3). **Date, time and place are fixed** |
| Removed | Nothing |

| Situation | What the poster sees | Code |
| --- | --- | --- |
| Changing the date, time or place of a paid event | "This event is paid for, so its date, time and place can't change." | `EVENT_LOCKED { fields }` |
| Editing a removed event | "That can't be done to this event in its current state." | `EVENT_STATE_INVALID` |

### UC-E09 Delete an event

**PRD:** U-32 · **Who:** the poster

1. **Delete** on the event. The screen warns that there is **no refund**.
2. The event disappears everywhere at once. Its payment record and invoice are kept (GST).

Deleting the account deletes all the person's events the same way.

---

## 6. Reports and moderation

### UC-E10 Report an event

**PRD:** U-33 · **Who:** logged-in customer or owner

1. **Report** on the event card or page; pick a reason: **Offensive or adult content**, **Fake or misleading event**, **Spam**, **Wrong place or date**, **Other** (a note of at least 5 characters needed).
2. "Thanks, our team will check." The reporter is told the outcome later.

**Rules**
- One report per person per event.
- A report never hides or removes the event; it stays live until a manager decides.
- The **3rd different reporter** alerts the managers. The managers' event queue lists the most-reported first.
- A person with 3 dismissed reports in 90 days loses the report option.

### UC-E11 What a manager can do, and what the poster sees

**PRD:** A-11b · **Who:** manager, admin or super admin (support can only request a removal)

| Action | Effect | Poster is told | Reporters are told |
| --- | --- | --- | --- |
| Dismiss | Event stays live; reports closed | – | Yes |
| Pause | Hidden until a manager restores it; **the end date doesn't move; no refund** | "Your event was paused by Adsapp" + reason | Yes |
| Restore | Live again (if it hasn't ended) | "Your event is live again" | – |
| Remove | Gone for good; **no refund** | "Your event was removed by Adsapp" + reason | Yes |
| Stop the poster posting | Can't create or pay for events (`EVENT_POSTING_BLOCKED`) | – | – |

Managers can also remove an event with no report. Illegal content is removed within the time the IT Rules require. Every action needs a reason and is written to the activity log.

---

## 7. Alerts

In-app (bell); the invoice also by email. Browser push is not wired yet.

| When | Who | Alert |
| --- | --- | --- |
| Payment verified | Poster | "Your event is live" |
| Paid but couldn't go live | Poster | "Payment refunded" with the amount |
| Paused / restored / removed by a manager | Poster | As in UC-E11 |
| Reports decided | Each reporter | "About your report" with the outcome |

## 8. Limits and settings at a glance

| Item | Value |
| --- | --- |
| Radius | 1, 3, 5, 10, 20 or 30 km |
| Feed page | 20 events |
| Search | 2 – 60 characters, titles and place names |
| Title / description / place name | 3–80 / 1–1,000 / 2–120 characters |
| Photos | 1 to 3, up to 10 MB each |
| Longest an event can run | Ends at most 30 days after posting (super admin setting, 1–90) |
| Price | One-time, set by the super admin (excl. GST; shown incl. GST); 0 = posting closed |
| Drafts | 10 a day per person |
| Reports | 1 per person per event |
| Refunds | Only automatic, when a paid event can't go live. None for deleting, pausing or removing |
