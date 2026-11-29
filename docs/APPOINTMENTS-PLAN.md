# Appointments (bookings) — plan

Draft, 29 November 2026. Covers backend (this repo) and the web app (frontend repo). Task IDs `AP-n` are used in the build order (section 11); requirement IDs `U-35 – U-37`, `S-21 – S-23` and `A-21` are proposed for the PRD.

## 1. What we are building

Any shop can take bookings for a time: a clinic (15-minute consultations), a car wash (45-minute washes, 3 bays), a salon, a repair shop or a tutor. The customer picks a **service**, a **day** and a **time**, and gets a confirmation. The shop sees **today's list**, calls people, and marks each one done or no-show. Payment happens at the shop.

The aim is something a clinic receptionist or a car-wash owner can set up in 2 minutes: switch bookings on, add one or two services, say how many customers they can take at once. Everything else has a sensible default.

## 2. When to build it

PRD §2 lists "table or service booking" as a **non-goal for the MVP**, feature freeze is 5 December and launch is 10 December. Recommendation: **build it right after launch** (start 11 December). v1 is about 2 weeks for one backend and one frontend developer working in parallel. It changes no billing or payment code (only a plan flag), so it can ship as a normal release after launch.

Before building: add the requirement IDs below to the PRD and move the item out of the non-goals, since CLAUDE.md says not to build things outside P0 without asking.

## 3. What keeps it simple: decisions

| Topic | v1 does | Not in v1 |
| --- | --- | --- |
| Capacity | One number: **"customers at the same time"** (1 doctor = 1, 3 wash bays = 3) | Picking a particular doctor, bay or stylist (v2 "providers") |
| Services | Name, duration, optional price ("from ₹…") | Packages, add-ons, variable prices |
| Hours | The shop's opening hours, unless the owner sets separate booking hours | Different hours per service |
| Confirmation | Confirmed at once by default; the owner can switch on "I confirm each booking" | — |
| Payment | At the shop | Advance or online payment (needs Razorpay Orders and refunds) |
| Reminders | In-app + web push 2 hours before | SMS or WhatsApp (DLT pending, cost per message) |
| Phone and walk-in bookings | The shop adds them, so one calendar holds everything | — |
| Time off | "Block time" for part of a day or whole days | Recurring blocks |
| Changing the time | Customer cancels and books again; shop moves it (AP-15, right after v1) | Customer self-reschedule |
| Custom question | One owner-set question, e.g. "Car number" or "Patient name and age" | Custom forms |
| Queue tokens ("you are #5") | No | A different product; maybe later |

## 4. How it works

### Customer (U-35 – U-37)

- **U-35 Book.** On a shop page that takes bookings, a **Book** button sits next to Call and WhatsApp. Steps: service (skipped when there's only one) → day (next 14 days by default; closed days greyed out) → time (free start times grouped Morning / Afternoon / Evening) → confirm (name, phone, the shop's question if any). Login is asked only at the last step (`requireLogin()`), and the user comes back to the same screen. Then: "Confirmed" or "Waiting for the shop to confirm".
- **U-36 My bookings.** `/appointments`: Upcoming and Past tabs. A booking shows shop, service, date and time, status, call, directions and cancel.
- **U-37 Cancel.** Until the start time, with an optional reason. The shop is told.
- Notifications: confirmed, declined or cancelled by the shop (with the reason), reminder 2 hours before.

### Shop (S-21 – S-23)

- **S-21 Booking settings and services** (owner only). One screen:

  | Setting | Default | Allowed |
  | --- | --- | --- |
  | Take bookings | Off | On / off |
  | Services | — | Up to 30: name ≤ 60, duration 5–480 min, price optional |
  | Customers at the same time | 1 | 1–20 |
  | Booking hours | Same as shop hours | Shop timings format |
  | I confirm each booking | Off | On / off |
  | Question for customers | None | Label ≤ 40 characters, required or optional |
  | *Advanced:* time between start times | 30 min | 10, 15, 20, 30, 60 |
  | *Advanced:* book up to | 14 days ahead | 1–60 |
  | *Advanced:* minimum notice | 60 min | 0–1440 |

- **S-22 Bookings board** (owner and staff). `/shop/appointments` opens on **today**, with a date strip for other days. Each card: time, service, customer name, tap-to-call phone, the answer to the shop's question, status, and the buttons that status allows. Pending bookings show a count in the dashboard menu.
- **S-23 Add a booking and block time** (owner and staff). "+ Add booking" for phone calls and walk-ins: service, time, name, phone (optional), note. If the time is full the sheet says so and offers "Add anyway". "Block time" closes a period (doctor's leave, a broken wash bay) so customers can't book it.

### Admin (A-21)

- Plan flag "Bookings" in A-09 (super admin edits, others view), logged like every plan change.
- Support can look up a user's or shop's bookings, read-only (AP-18, after v1).

## 5. Rules (become CLAUDE.md rule 17)

1. **Who can take bookings.** Shop `live` + `Plan.appointmentsAllowed` + `AppointmentSettings.enabled` + at least one active service: `bookingsAccess(plan, shop, settings)` in `packages/shared` → `{ open, reason: 'plan' | 'off' | 'no_services' | 'shop_not_live' | null }`. Otherwise new bookings get `BOOKINGS_UNAVAILABLE { reason }`. Checked at booking time, so **billing needs no change**: losing the plan stops new bookings, existing bookings stay valid and the shop can still manage them, settings and services are kept.
2. **The server makes the slots.** A start time is bookable only if the slot engine (section 7) lists it for that service and day: on the step grid, inside booking hours, not on a holiday, not blocked, at least `minNoticeMin` from now, at most `maxDaysAhead` days ahead, and with room under `capacity` for the whole duration. Anything else → `SLOT_UNAVAILABLE`. The client never sends an end time; the server computes it from the service.
3. **No double booking.** Create and move run in one transaction that first locks the shop's settings row (`SELECT … FROM appointment_settings WHERE shop_id = $1 FOR UPDATE`), then runs the capacity check again, then inserts. Two people taking the last seat at the same moment: one wins, the other gets `SLOT_UNAVAILABLE`.
4. **What uses capacity.** Appointments that are `pending` or `confirmed` use one seat for `[startsAt, endsAt)`. A block uses every seat for its period. `completed`, `no_show` and `cancelled` free the seat.
5. **Status.** Allowed moves only, one conditional `updateMany … WHERE status = current` like orders, each writing an `AppointmentStatusEvent` and an activity-log entry:

   ```
   pending ──confirm──► confirmed ──► completed      (shop, from the start time)
      │                     │     └──► no_show        (shop, from the start time)
      └────► cancelled ◄────┘
             by customer (before start), shop (before start, reason required),
             system (still pending at start, account deleted, shop suspended)
   ```

   With "I confirm each booking" off, a booking starts `confirmed`. A booking nobody marks stays `confirmed` and shows as "past" (derived, like event `ended`; no job flips it).
6. **Shop-added bookings.** `source = shop`, no `userId`, name typed by the shop, phone optional. They skip minimum notice and the days-ahead limit, may be outside booking hours, and may go over capacity only with `force: true`.
7. **Who.** Customers: `@Roles('user', 'owner')`; an owner can't book at their own shop (`FORBIDDEN`); staff can't use customer routes. Shop routes: `@ShopAccess(ShopPermission.HANDLE_APPOINTMENTS)` for the board, status, adding bookings and blocks (in `STAFF_PERMISSIONS`); `MANAGE_PROFILE` (owner only) for settings and services. The shop always comes from `@CurrentShop()`.
8. **Limits.** At most 2 upcoming bookings per user per shop and 5 in total (`APPOINTMENT_LIMIT { limit }`); 10 booking attempts per user per hour and 60 slot look-ups per IP per minute (`RateLimitService`).
9. **Copies.** Service name, duration and price, customer name and phone are copied onto the appointment, so later edits never change it. Removing a used service makes it inactive instead of deleting it.
10. **Privacy (rule 13).** Only the shop the booking is with sees the customer's phone. The phone is the account's phone, or one the customer types for this booking only. Account deletion (`account-deletion.ts`): upcoming bookings become `cancelled` by system (shop told), and every booking of the user has phone and note cleared and name set to "Deleted user".
11. **Shop status.** Paused: no new bookings, existing ones stay. Suspended (`ShopStatusService.apply`): upcoming bookings are cancelled by system and customers are told, so nobody turns up at a suspended shop. Restoring doesn't bring them back.
12. **Time.** `startsAt` / `endsAt` are `timestamptz` in UTC; days and hours are India time, using `indiaClock` / `indiaDayStart` in `packages/shared/src/time.ts`.

## 6. Data model

New file `apps/api/prisma/schema/appointments.prisma`, one migration.

```prisma
enum AppointmentStatus {
  pending   // waiting for the shop (only with "I confirm each booking")
  confirmed
  completed
  no_show
  cancelled

  @@map("appointment_status")
}

enum AppointmentSource {
  online // the customer booked in the app
  shop   // the shop added it: phone call or walk-in

  @@map("appointment_source")
}

enum AppointmentCancelledBy {
  customer
  shop
  system

  @@map("appointment_cancelled_by")
}

/// One row per shop, created the first time the owner saves the settings (S-21).
/// Also the row create/move lock (rule 17.3).
model AppointmentSettings {
  shopId         String   @id @map("shop_id") @db.Uuid
  enabled        Boolean  @default(false)
  /// Customers served at the same time: doctors, wash bays, chairs.
  capacity       Int      @default(1)
  slotStepMin    Int      @default(30) @map("slot_step_min")
  maxDaysAhead   Int      @default(14) @map("max_days_ahead")
  minNoticeMin   Int      @default(60) @map("min_notice_min")
  /// false = bookings are confirmed at once.
  requireConfirm Boolean  @default(false) @map("require_confirm")
  /// ShopTimings (shopTimingsSchema); null = the shop's opening hours.
  hours          Json?
  /// The shop's one question, e.g. "Car number".
  noteLabel      String?  @map("note_label")
  noteRequired   Boolean  @default(false) @map("note_required")
  updatedAt      DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  shop Shop @relation(fields: [shopId], references: [id], onDelete: Cascade)

  @@map("appointment_settings")
}

/// What customers can book (S-21). Never deleted once used: made inactive.
model BookableService {
  id          String   @id @default(uuid(7)) @db.Uuid
  shopId      String   @map("shop_id") @db.Uuid
  name        String
  description String?
  durationMin Int      @map("duration_min")
  /// Shown as "from ₹…", paid at the shop; null = no price shown. Paise.
  price       Int?
  isActive    Boolean  @default(true) @map("is_active")
  sortOrder   Int      @default(0) @map("sort_order")
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime @updatedAt @map("updated_at") @db.Timestamptz(3)

  shop         Shop          @relation(fields: [shopId], references: [id], onDelete: Cascade)
  appointments Appointment[]

  @@index([shopId, isActive])
  @@map("bookable_services")
}

model Appointment {
  id            String                  @id @default(uuid(7)) @db.Uuid
  /// Short number shown to people, e.g. #1042.
  number        BigInt                  @unique @default(autoincrement())
  shopId        String                  @map("shop_id") @db.Uuid
  /// null for bookings the shop added (source = shop).
  userId        String?                 @map("user_id") @db.Uuid
  serviceId     String?                 @map("service_id") @db.Uuid
  serviceName   String                  @map("service_name")
  durationMin   Int                     @map("duration_min")
  price         Int?
  startsAt      DateTime                @map("starts_at") @db.Timestamptz(3)
  endsAt        DateTime                @map("ends_at") @db.Timestamptz(3)
  status        AppointmentStatus
  source        AppointmentSource
  customerName  String                  @map("customer_name")
  customerPhone String?                 @map("customer_phone")
  /// The answer to the shop's question, or the shop's own note.
  note          String?
  cancelledBy   AppointmentCancelledBy? @map("cancelled_by")
  statusReason  String?                 @map("status_reason")
  createdById   String?                 @map("created_by_id") @db.Uuid
  remindedAt    DateTime?               @map("reminded_at") @db.Timestamptz(3)
  createdAt     DateTime                @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt     DateTime                @updatedAt @map("updated_at") @db.Timestamptz(3)

  shop          Shop                     @relation(fields: [shopId], references: [id])
  user          User?                    @relation(fields: [userId], references: [id])
  service       BookableService?         @relation(fields: [serviceId], references: [id], onDelete: SetNull)
  events        AppointmentStatusEvent[]
  notifications Notification[]

  @@index([shopId, startsAt])
  @@index([userId, startsAt])
  @@index([status, startsAt])
  @@map("appointments")
}

/// Timeline, one row per status change (like OrderStatusEvent).
model AppointmentStatusEvent {
  id            String            @id @default(uuid(7)) @db.Uuid
  appointmentId String            @map("appointment_id") @db.Uuid
  status        AppointmentStatus
  actorId       String?           @map("actor_id") @db.Uuid
  reason        String?
  createdAt     DateTime          @default(now()) @map("created_at") @db.Timestamptz(3)

  appointment Appointment @relation(fields: [appointmentId], references: [id], onDelete: Cascade)

  @@index([appointmentId, createdAt])
  @@map("appointment_status_events")
}

/// Time the shop closed for bookings (S-23): uses every seat.
model AppointmentBlock {
  id          String   @id @default(uuid(7)) @db.Uuid
  shopId      String   @map("shop_id") @db.Uuid
  startsAt    DateTime @map("starts_at") @db.Timestamptz(3)
  endsAt      DateTime @map("ends_at") @db.Timestamptz(3)
  note        String?
  createdById String   @map("created_by_id") @db.Uuid
  createdAt   DateTime @default(now()) @map("created_at") @db.Timestamptz(3)

  shop Shop @relation(fields: [shopId], references: [id], onDelete: Cascade)

  @@index([shopId, startsAt])
  @@map("appointment_blocks")
}
```

In the migration's SQL: checks `ends_at > starts_at` on both tables, `capacity BETWEEN 1 AND 20`, `duration_min BETWEEN 5 AND 480`, and "a shop booking or a user" (`source = 'shop' OR user_id IS NOT NULL`).

Changes to existing models:

- `Plan.appointmentsAllowed Boolean @default(false)`; seed Basic and Premium `true`, Free `false` (open question 2).
- `NotificationType`: add `new_appointment` (to the shop) and `appointment_update` (to the customer); `Notification.appointmentId` (nullable, cascade).
- `Shop` and `User`: the back-relations only.

## 7. Slot engine

A pure function in `apps/api/src/modules/appointments/slots.ts`, unit-tested on its own; the API calls it, the browser only shows its answer.

```
slotsFor(date, service, settings, shopTimings, busy, now):
  hours = settings.hours ?? shopTimings
  if date's weekday is a holiday or has no periods → []
  for each opening period of that weekday:
    for t = period.open; t + service.duration ≤ period.close; t += settings.slotStepMin:
      start = indiaDayStart(date) + t minutes; end = start + duration
      skip if start < now + minNotice, or start > now + maxDaysAhead days
      skip if [start, end) overlaps a block
      overlapping = busy appointments (pending | confirmed) that overlap [start, end)
      skip if the most of them running at one moment ≥ capacity   (sweep over their start times)
      add start
```

Each day is one indexed query (`shopId`, `startsAt` in the day ± 8 h) for appointments and blocks, then work in memory; a busy shop has tens of bookings a day. No cache: answers must be current, and the query is cheap. A shift that ends after midnight is two periods in the shop timings already, so it needs no special case.

## 8. API

Paths follow the orders module (`POST /orders`, `GET /me/orders`, `POST /shop/orders/:id/status`).

| Method and path | Who | What |
| --- | --- | --- |
| `GET /browse/shops/:slug/booking` | Public | Open or not (with reason), active services, days ahead, closed weekdays, the shop's question |
| `GET /browse/shops/:slug/booking/slots?serviceId&date` | Public, rate limited | Free start times for that day + `nextOpenDate` when the day is full |
| `POST /appointments` | user, owner | `{ shopId, serviceId, startsAt, note?, phone? }` → the appointment |
| `GET /me/appointments?when=upcoming\|past&cursor` | user, owner | My bookings, 20 per page |
| `GET /me/appointments/:id` | user, owner | One booking with its timeline |
| `POST /me/appointments/:id/cancel` | user, owner | `{ reason? }` |
| `GET`, `PUT /shop/appointments/settings` | owner | S-21 settings |
| `GET`, `POST /shop/appointments/services`; `PUT`, `DELETE …/:id` | owner | Services; delete makes a used service inactive |
| `GET /shop/appointments?date` | owner, staff | The day's list + `{ pending, today }` counts |
| `GET /shop/appointments/:id` | owner, staff | Detail with phone and timeline |
| `GET /shop/appointments/slots?serviceId&date` | owner, staff | Every start time with free seats, full ones marked (for "Add booking") |
| `POST /shop/appointments` | owner, staff | Phone or walk-in booking `{ serviceId, startsAt, customerName, customerPhone?, note?, force? }` |
| `POST /shop/appointments/:id/status` | owner, staff | `{ status: confirmed \| completed \| no_show \| cancelled, reason? }` |
| `GET`, `POST /shop/appointments/blocks`; `DELETE …/:id` | owner, staff | Block time |

The public shop response (`GET /browse/shops/:slug`) gets one extra field, `bookable: boolean` (adding a field is not a breaking change). Regenerate the typed client with `pnpm api:generate`.

New error codes in `packages/shared/src/errors.ts`: `BOOKINGS_UNAVAILABLE { reason }`, `SLOT_UNAVAILABLE`, `APPOINTMENT_STATE_INVALID { status, allowed }`, `APPOINTMENT_LIMIT { limit }`.

Notifications through `NotifierService.notify` after the change commits:

| When | To | Example |
| --- | --- | --- |
| Customer books | Owner + active staff | "New booking #1042 · Fri 6 Dec, 4:30 PM · Full wash" |
| Shop confirms, or the booking is confirmed at once | Customer | "Booking confirmed · City Clinic · Fri 6 Dec, 4:30 PM" |
| Shop cancels or declines | Customer | "City Clinic cancelled your booking: doctor on leave" |
| Customer cancels | Owner + active staff | "Booking #1042 cancelled by the customer" |
| Pending at start time | Customer + shop | "City Clinic didn't confirm in time" |
| 2 hours before (confirmed only) | Customer | "Reminder: Full wash at Shine Car Spa at 4:30 PM" |

## 9. Worker job

One repeatable job, `appointments.tick`, every 5 minutes (no delayed job per booking, so nothing to cancel or move when a booking changes):

- `pending` with `startsAt ≤ now` → `cancelled` by system, both sides told.
- `confirmed` with `startsAt` within the next 2 hours and `remindedAt` null → claim `remindedAt` with a conditional update, then push the reminder. Bookings made less than 2 hours ahead don't get one.

Both steps are idempotent and use the `(status, startsAt)` index.

## 10. Web screens (frontend repo)

Customer (`apps/web/src/app/(customer)`):

- `s/[slug]` — **Book** button when `bookable` (server component; the button is a link).
- `s/[slug]/book` — client component, 4 steps (service, day, time, confirm); `requireLogin()` before submit; success screen with "My bookings".
- `appointments` and `appointments/[id]` — list with tabs, detail with cancel, call and directions; linked from the profile menu and from notifications.

Shop (`apps/web/src/app/shop/(dashboard)`):

- `appointments` — day board, date strip, pending count, "+ Add booking" and "Block time" sheets, status buttons.
- `appointments/settings` — S-21 screen; services listed inline with add and edit sheets.
- Dashboard menu item **Bookings** with the pending count. When the plan doesn't allow bookings, the page explains which plan does and links to billing.

All screens: mobile-first at 360 px, 44 px tap targets, loading, empty and error states, server error codes mapped to text (no front-end-only checks; the forms mirror the shared zod schemas for quick feedback only).

## 11. Build order

### Phase 1 — v1 core (backend about 5 days, frontend about 5 days, in parallel)

| ID | Task | Side |
| --- | --- | --- |
| AP-1 | PRD requirement IDs; CLAUDE.md rule 17; shared zod schemas, `bookingsAccess`, permission `HANDLE_APPOINTMENTS` in `STAFF_PERMISSIONS`, error codes, plan default | BE |
| AP-2 | Migration: section 6 tables and checks, `Plan.appointmentsAllowed`, notification types; seed demo services for one demo shop | BE |
| AP-3 | Settings and services endpoints | BE |
| AP-4 | Slot engine + unit tests (section 12) | BE |
| AP-5 | Public booking info and slots; book, my bookings, cancel; lock, limits, rate limits | BE |
| AP-6 | Shop board, status moves, timeline, notifications | BE |
| AP-7 | Phone and walk-in bookings, block time, staff slot view | BE |
| AP-8 | Settings and services screens | FE |
| AP-9 | Booking flow on the shop page | FE |
| AP-10 | Shop bookings board, add booking and block time sheets | FE |
| AP-11 | My bookings list and detail | FE |

### Phase 2 — making it dependable (about 3 days)

| ID | Task | Side |
| --- | --- | --- |
| AP-12 | `appointments.tick` job: expire pending, reminders | BE |
| AP-13 | Account deletion, shop suspension, plan flag in the A-09 admin screen | BE + admin |
| AP-14 | Playwright: book → shop confirms → completed; two users race for the last seat; customer cancels; plan without bookings | FE |

### Phase 3 — after v1, only when asked

| ID | Task |
| --- | --- |
| AP-15 | Shop moves a booking to another time (same lock and check; customer told) |
| AP-16 | "Book online" badge and `bookable=true` filter in the shops list (part of the browse cache key) |
| AP-17 | Insights: `appointment` ShopEvent type (`ALTER TYPE … ADD VALUE`, keeping the partitioning) and a bookings chart from `ShopDailyStats` |
| AP-18 | Support look-up of a user's or shop's bookings (read-only) |
| AP-19 | "Add to calendar" (.ics download) |

Later (v2): choosing a provider (doctor, bay, stylist) with their own hours, advance payment, SMS or WhatsApp reminders, repeat bookings, a no-show count the shop can see.

## 12. Tests

Unit (Jest), one or more per rule:

- Slot engine: holiday, empty day, two periods in a day, a shift past midnight, step alignment, service longer than what's left of a period, minimum notice, days-ahead limit, blocks, capacity 1 and 3 with mixed durations (a 45-minute and a 15-minute booking overlapping), cancelled and no-show bookings freeing their seat.
- Booking: off-grid start time → `SLOT_UNAVAILABLE`; full → `SLOT_UNAVAILABLE`; two creates in parallel for the last seat → exactly one wins; per-shop and total limits; owner at own shop → `FORBIDDEN`; plan without bookings, bookings off, no services, shop not live → `BOOKINGS_UNAVAILABLE` with the right reason; required question.
- Status: every allowed and refused move; completed and no-show only from the start time; two parallel moves → one wins; timeline and activity log written.
- Shop bookings: skip notice and hours; over capacity only with `force`.
- Job: expires pending once, reminds once, skips bookings made inside 2 hours.
- Deletion and suspension clear and cancel as in rules 10 and 11.

End to end (Playwright, against the real API): AP-14.

## 13. Open questions

1. **Before or after the 10 December launch?** Recommended: after (section 2).
2. **Which plans get bookings?** Recommended: a plan flag, on for Basic and Premium, off for Free; the super admin can switch it on for Free to get more clinics on board. The other way is a paid "Bookings add-on" like Delivery, which earns more but needs a new subscription kind and billing-sync work.
3. **Do clinics with 2 or more doctors need patients to choose the doctor in v1?** Recommended: no. Capacity covers "any free doctor", and choosing a doctor is the v2 providers work.
4. **Limits:** are 2 upcoming bookings per shop and 5 in total right for users?
5. **Staff:** OK for staff to handle bookings (the board, adding bookings, blocking time) but not settings and services? This adds one permission to `STAFF_PERMISSIONS`, which is RBAC, so it needs your OK.
