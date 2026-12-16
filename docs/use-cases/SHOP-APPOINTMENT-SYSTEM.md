# Appointment system (tokens) — full use cases

How shops with a package that includes **Appointments** take bookings, and how customers book. Written 11 December 2026 from the server rules (CLAUDE.md rule 17, `packages/shared/src/appointments.ts`, `apps/api/src/modules/appointments`) and the built screens. Requirement IDs: U-35 – U-37 (customer), S-21 – S-23 (shop). The PRD has no table rows for these IDs; this document and the code are the reference. The older `docs/APPOINTMENTS-PLAN.md` (services and time slots) is out of date.

## 1. What it is

A **token system**, the way a clinic, salon or car wash already works — not exact time slots.

- The shop runs one or more **queues**: one per doctor of a clinic, salon chair or car-wash bay. Each queue has its own weekly **sessions** (for example 9:00–11:00 and 14:00–17:00) and its own token numbers.
- Each session has a number of tokens: its length ÷ the minutes per person. Numbers run on through the queue's day.
- A customer picks a queue, a day and a session and gets the **lowest free token number**. They see a **time window** ("Come between 9:45–10:30 AM"), never an exact time.
- The shop sees exact planned times and phone numbers, adds walk-ins (even past the limit, as extra tokens E1, E2 …), approves, marks done or "didn't come", and closes days for leave or holidays.
- Tokens are free. The customer pays at the shop, as today. Adsapp takes no payment for bookings.

## 2. Words used here

| Word | Meaning |
| --- | --- |
| **Queue** | A doctor, chair, counter or bay with its own sessions and numbers. Customers see its name and a line under it ("Dr. Meera Nair · ENT"). Every shop starts with one; shops from before 11 Dec 2026 got one called "Main" |
| **Session** | A block of time on a weekday when one queue sees people, with the minutes per person |
| **Token** | A numbered place in a queue's day: `#1`, `#2` … |
| **Extra token** | `E1`, `E2` …: a walk-in the shop adds after every number is taken; planned after the session ends |
| **Window** | What the customer sees: 15 minutes either side of the planned time, widened to quarter hours, kept inside the session |
| **Booking window** | How far ahead customers can book: the next N days (1–30) or until the end of this month. The booking page shows "Bookings open till [last day]" |
| **Walk-in** | A booking the shop adds itself (in person or by phone). Confirmed at once |
| **Frozen day** | A day that already has tokens or a closure. It keeps its sessions and numbers even if the weekly schedule changes later |

## 3. Who can do what

| Action | Owner | Staff on no queue (receptionist) | Staff tied to queues (a doctor's own login) |
| --- | --- | --- | --- |
| Bookings on/off, auto-approve, booking window | ✅ | ❌ | ❌ |
| Add, rename, reorder, switch off, delete queues; tie staff to queues | ✅ | ❌ | ❌ |
| Set a queue's weekly sessions | ✅ | ✅ all queues | ✅ own queues |
| See the token board and its badge | ✅ | ✅ all queues | ✅ own queues |
| Approve, reject, done, didn't come, cancel | ✅ | ✅ all queues | ✅ own queues |
| Add walk-ins and extra tokens | ✅ | ✅ all queues | ✅ own queues |
| Close or reopen a session, a day or up to 31 days | ✅ | ✅ all queues | ✅ own queues |
| Get "new booking" alerts | ✅ | ✅ all queues | ✅ own queues |

A staff login tied to some queues gets "not found" for any other queue. Owners and staff can't book a token at their own shop as customers.

## 4. Which packages include it

| Package | Queues allowed (default) |
| --- | --- |
| 5 posts + Appointments | 1 |
| 5 posts + Appointments + Delivery | 1 |
| Basic + Appointments | 3 |
| Basic + Appointments + Delivery | 3 |
| Premium + Appointments | 5 |
| Premium + Appointments + Delivery | 5 |
| Packages without Appointments | 0 — the booking settings say "Bookings need a package with Appointments." |

The super admin can change the number of queues per package. A package without Appointments can't be given any queues.

**Customers can book only when all of these are true:** the shop is live; its package includes Appointments and is paid; the owner switched bookings on; and at least one queue is bookable (switched on, within the package's queue limit, not deleted) and has at least one session.

## 5. Token maths

**Tokens in a session** = whole people only: `floor(length in minutes ÷ minutes per person)`.

Example, one queue with 6 minutes per person:

| Session | Length | Tokens | Numbers |
| --- | --- | --- | --- |
| 9:00–11:00 | 120 min | 20 | #1 – #20 |
| 14:00–17:00 | 180 min | 30 | #21 – #50 |

With 7 minutes per person, 9:00–11:00 gives 17 tokens (#1 – #17; the last 1 minute is unused).

**Planned time** (the shop sees it): session start + (number − first number of the session) × minutes. #13 at 6 minutes starting 9:00 → 9:00 + 12 × 6 = **10:12**.

**Window** (the customer sees it): 15 minutes either side, widened to quarter hours, never before the session starts and (for numbered tokens) never after it ends. #13 at 10:12 → 9:57–10:27 → **9:45–10:30 AM**. #1 at 9:00 → **9:00–9:15** (not before the start).

**Extra tokens:** E1 is planned at the session's end time, E2 one slot later, and so on. Their window may run past the session's end.

**Which number a customer gets:** the lowest number nobody holds whose planned time hasn't passed. Numbers of cancelled and rejected bookings are given out again. If free numbers are left only in the past part of a session, the customer is told the session is over for today and to pick a later one.

## 6. Setting up (owner)

### UC-AP01 Switch bookings on

**Who:** owner · **Screen:** Appointments → Sessions & settings (`/shop/appointments/settings`)

1. **Take bookings:** on or off. Off = customers can't book; tokens already given stay.
2. **Approve bookings automatically:** on = bookings are confirmed at once; off = each booking waits for the shop's approval (status *waiting*).
3. **Booking window:** the next N days (1–30, today included), or until the end of this month.
4. The screen shows whether **customers can book** now and, if not, why:

| Reason | Shown when |
| --- | --- |
| Package | The package doesn't include Appointments (or it ended) |
| Shop not live | The shop is setting up, going live, paused or suspended |
| Off | Bookings are switched off |
| No sessions | No bookable queue has any session |

### UC-AP02 Add a queue (doctor, chair or bay)

**Who:** owner · **Screen:** Sessions & settings → Doctors, chairs or counters

1. **Name** (2–60 characters, e.g. "Dr. Meera Nair", "Chair 2", "Bay 1") and an optional **line under the name** (up to 80, e.g. "ENT · MBBS, MS").
2. Optionally set its weekly sessions now (UC-AP03).
3. Save. With one queue, customers skip the picker; with more, they pick first.

**Limit:** the package's queue count. Over it: "Your package allows N appointment queues (doctors, chairs or counters). Choose a bigger package to add more." (`PLAN_LIMIT_REACHED { resource: appointment_queue }`).

### UC-AP03 Set a queue's weekly sessions

**Who:** owner, or staff who handle the queue · **Screen:** Sessions & settings → the queue

1. For each weekday, add up to **4 sessions**: start, end (24-hour times; "24:00" allowed as an end) and **minutes per person** (2–240).
2. A day with no sessions has no bookings (a weekly holiday).
3. Save. The screen shows the tokens each session gives.

**Rules**
- Sessions on one day can't overlap; each must end after it starts and be at least one person's time long.
- **Days already booked or closed keep their old sessions** (they are listed as frozen). The new schedule applies to days with no tokens yet.

| Situation | Message |
| --- | --- |
| End before start | "The session must end after it starts" |
| Shorter than one person's time | "The session is shorter than the time for one person" |
| Overlap | "Sessions overlap" |

### UC-AP04 Change a queue

**Who:** owner

- **Rename** or change the line under the name.
- **Reorder** (display order for customers and on the board).
- **Taking bookings** off: hidden from customers, no new online bookings; the shop can still add walk-ins and tokens already given stay.
- **Staff who handle it:** tick staff logins (up to 20). They then see and get alerts for this queue only (unless they are on no queue at all, which means all queues).

### UC-AP05 Delete a queue

**Who:** owner

1. Delete is **refused while the queue has upcoming tokens**: "N upcoming tokens still in this queue. Close its days on the token board first; the customers will be told." (`QUEUE_HAS_BOOKINGS`).
2. After its days are closed (UC-AP14), delete works. A queue with past tokens is **archived** (its name stays on the history); a queue never used is deleted.

### UC-AP06 Give a doctor their own login

**Who:** owner

1. Staff → add a staff login for the doctor (see SHOP-SIDE-USE-CASES UC-S22).
2. Sessions & settings → the doctor's queue → Staff who handle it → tick the login.
3. The doctor logs in on the Staff tab: the board, badge and alerts show only their queue.
4. A receptionist login tied to no queue sees every queue.

## 7. How customers book

### UC-AP07 A customer books a token

**PRD:** U-35, U-36 · **Who:** customer (logged in to book) · **Screen:** `/s/<shop>/book`

1. The customer taps **Book a token** (on the shop card, the shop page, or Home → Book a token → a shop).
2. The page shows "Bookings open till [day]" and the queues. With more than one, the customer picks the doctor, chair or counter.
3. The customer picks a day (today to the last open day; days without free tokens are greyed out) and a session. Each session shows the tokens left and its state: **open**, **full**, **closed**, or **over** (its last token time has passed).
4. The customer types the **name and phone of whoever is coming** (filled in from their profile; it can be someone else, such as a parent).
5. A guest is asked to log in, then taps **Get my token** again.
6. The token appears: "Token #14 · Come between 9:45–10:30 AM on Fri 12 Dec". With auto-approve it is *confirmed*; otherwise *waiting for the shop*.

**Rules the server checks**
- The shop takes bookings (section 4) and the queue is bookable.
- The day is inside the booking window.
- **At most 2 active tokens per customer per shop per day** (counted over all its queues).
- **At most 3 upcoming tokens per customer at one shop** across all days.
- **10 booking tries an hour** per customer.
- The owner and staff can't book at their own shop.
- Two people tapping at once never get the same number.

| Situation | What the customer sees | Code |
| --- | --- | --- |
| Shop's package has no Appointments | "Bookings need a package with Appointments." | `APPOINTMENTS_UNAVAILABLE { reason: package }` |
| Bookings off | "This shop isn't taking bookings right now." | `APPOINTMENTS_UNAVAILABLE { reason: off }` |
| No sessions set | "This shop hasn't set any booking sessions yet." | `APPOINTMENTS_UNAVAILABLE { reason: no_sessions }` |
| Shop not live | "This shop isn't live on Adsapp right now." | `APPOINTMENTS_UNAVAILABLE { reason: shop_not_live }` |
| Every token taken | "Every token in this session is taken. Pick another session." | `SESSION_FULL` |
| Session closed, over, no session at that time, or day outside the window | "This session can't be booked: it's closed, over, or outside the booking days." | `SESSION_UNAVAILABLE { reason: closed / over / no_session / outside_window }` |
| That queue stopped taking bookings | "This doctor or counter isn't taking bookings right now. Pick another." | `SESSION_UNAVAILABLE { reason: queue_unavailable }` |
| Third token on one day | "You can hold 2 tokens at this shop on one day." | `APPOINTMENT_LIMIT { scope: day }` |
| Fourth upcoming token | "You already hold 3 upcoming tokens here. Cancel one to book another." | `APPOINTMENT_LIMIT { scope: shop }` |
| Own shop | "You can't book a token at your own shop." | `OWN_SHOP_APPOINTMENT` |
| More than 10 tries an hour | "Too many tries. Try again in N minutes." | `RATE_LIMITED` |

After a full, closed or unavailable answer the page reloads the sessions so the customer sees the current state.

### UC-AP08 A customer sees and cancels tokens

**PRD:** U-37 · **Screen:** `/appointments`, `/appointments/<id>`

1. **Upcoming** (soonest first) and **Past** (newest first).
2. Each shows the shop, queue, day, session, window, the name and phone given, and the status.
3. **Cancel** (optional reason) is possible until the token's planned time. The shop's queue staff are told: "Token #14 cancelled — [name] cancelled: [reason]".

| Status the customer sees | Stored status |
| --- | --- |
| Waiting for the shop | `pending` |
| Confirmed | `confirmed` |
| Not accepted (with the shop's reason) | `rejected` |
| Cancelled (by you, by the shop with a reason, or by the system) | `cancelled` |
| Completed | `completed` |
| Didn't come | `no_show` |

## 8. Daily work: the token board

### UC-AP09 Open the token board

**Who:** owner and staff · **Screen:** Appointments (`/shop/appointments`)

1. Today by default; **Previous day / Next day** to move.
2. One tab or column per queue the login handles. A queue that is off or over the package limit is marked ("Off", "Over package limit").
3. Each session shows its time, minutes per person, token range, **tokens left**, and its bookings in token order with the **exact planned time**, name, phone, **Online** or **Walk-in**, and status.
4. The menu badge shows bookings waiting for approval (any day, in the queues the login handles).
5. The board refreshes every 30 seconds while open.

### UC-AP10 Approve or reject a booking

**Who:** owner and staff · **When:** "Approve bookings automatically" is off

1. A new booking arrives as *waiting*; the queue's staff get "New booking #14 · Dr. Meera · approve it".
2. **Approve** → confirmed; the customer gets "Token #14 confirmed".
3. **Reject** needs a reason (3–200 characters) → the customer gets "Token #14 not accepted — [reason]". The number becomes free again.
4. **Not answered in time:** a job every 5 minutes cancels bookings still waiting when their planned time comes; the customer is told "[Shop] didn't confirm it in time."

### UC-AP11 Add a walk-in or phone booking

**Who:** owner and staff

1. On a session, tap **Add walk-in**: name, phone (optional), and the queue.
2. It is **confirmed at once** ("Walk-ins are confirmed at once.") and gets the lowest free number, like an online booking.
3. **When the session is full**, the shop is offered an **extra token**: it gets E1, E2 … after the session's last token, planned from the session's end time.
4. Walk-ins work even on a queue switched off for customers, but not on a queue over the package limit.

**Rules:** walk-ins don't count towards any customer limit; an extra token doesn't use a numbered place, so "tokens left" doesn't change.

### UC-AP12 Mark done or "didn't come"

**Who:** owner and staff

- **Done** (completed) or **Didn't come** (no-show) on a confirmed token. These two buttons appear **only once its session has started**; the server refuses them earlier too.
- The board shows only the moves the server allows for each token. Nothing moves back. A tap on another device that already moved the token gets "This token has already moved on. Refreshing it." (`APPOINTMENT_STATE_INVALID`).

**Status moves the shop can make**

| From | To |
| --- | --- |
| Waiting (`pending`) | Approve (confirmed), Reject, Cancel |
| Confirmed | Done, Didn't come, Cancel |
| Rejected, Cancelled, Completed, Didn't come | — (final) |

Reject and Cancel always need a reason the customer sees.

### UC-AP13 Cancel one booking (shop)

**Who:** owner and staff

**Cancel token** with a reason (e.g. "Doctor called away for an emergency"). The customer gets "Token #14 cancelled — [reason]".

### UC-AP14 Close a session, a day, or leave of several days

**Who:** owner and staff · **Screen:** token board

1. **Close session** on one session; or **Close [queue] for the day or leave** for one queue; or **Close all queues** (a holiday).
2. Give a reason (3–200 characters; customers see it) and, for days, an optional **Closed until** date — up to 31 days in one go (a doctor's leave).
3. Every waiting or confirmed token in what is closed is **cancelled**, and each customer gets "Token #N cancelled — [reason]".
4. Closed sessions show as closed to customers; the closure holds even if the weekly schedule changes later.

**Rules:** only today or later ("That day is over." for past days). A specific session time that doesn't exist on that day is refused.

### UC-AP15 Reopen

**Who:** owner and staff

**Reopen** a closed session or days. They take bookings again. **Tokens cancelled by the closing stay cancelled** — customers must book again.

## 9. Alerts

All in-app (bell). Browser push is not wired yet. Tokens never cost WhatsApp credits.

| When | Who | Alert |
| --- | --- | --- |
| A customer books | Owner + staff who handle that queue | "New booking #14 · Dr. Meera" (+ "· approve it" when manual); the queue name is left out when the shop has one queue |
| A customer books | The customer | "Token #14 confirmed" or "Token #14 booked — [Shop] will confirm it", with the day and window |
| The shop approves, rejects or cancels | The customer | "Token #14 confirmed / not accepted / cancelled", with the reason |
| A closing cancels tokens | Each customer | "Token #N cancelled — [reason]" |
| A waiting booking reaches its time unanswered | The customer | "Token #N cancelled — [Shop] didn't confirm it in time." |
| 7 AM India time on the day | Every customer with a confirmed token that day (once) | "Today: token #14 at Kurian Family Clinic · Dr. Meera Nair — Please come between 9:45–10:30 AM." |
| A customer cancels | Owner + staff who handle that queue | "Token #14 cancelled — [name] cancelled: [reason]" |

Alerts name the place as "Shop · Queue"; a queue called "Main" (or named like the shop) isn't named.

## 10. What happens when things change

| Change | Effect on tokens |
| --- | --- |
| Package ends or moves to one without Appointments | New bookings stop (reason *package*). **Tokens already given stay valid**; the board still works for them. Owner told "Appointments ended" |
| Package allows fewer queues (downgrade, or the admin lowers it) | The newest queues are marked **over the package limit**: no new bookings or walk-ins; tokens given stay; they come back after an upgrade |
| Owner switches bookings off | New bookings stop; tokens stay |
| A queue is switched off | Hidden from customers; walk-ins still possible; tokens stay |
| Weekly schedule edited | Applies only to days with no tokens or closures yet |
| Shop paused by a manager | Customers can't book (shop not live); tokens stay |
| Shop suspended | Upcoming tokens are cancelled |
| A customer deletes their account | Their upcoming tokens are cancelled and their name and phone cleared |

## 11. Limits at a glance

| Limit | Value |
| --- | --- |
| Queues per shop | Package setting (1 / 3 / 5 by default) |
| Sessions per weekday per queue | 4 |
| Minutes per person | 2 – 240 |
| Booking window | 1 – 30 days, or to the month end |
| Close or reopen in one go | Up to 31 days |
| Active tokens per customer per shop per day | 2 |
| Upcoming tokens per customer per shop | 3 |
| Booking tries per customer | 10 an hour |
| Availability look-ups | 60 a minute per network |
| Name on a booking | 2 – 60 characters |
| Reasons | 3 – 200 characters |
| Queue name / line under it | 2 – 60 / up to 80 characters |
| Staff per queue | Up to 20 |

## 12. Not in this system

- No exact appointment times for customers, no payments or deposits, no service menu or prices.
- No hotel, hall or turf booking requests (dropped 11 Dec 2026); such businesses don't take a package with Appointments.
- No WhatsApp or SMS messages to customers about tokens; alerts are in-app.
