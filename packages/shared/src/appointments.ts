import { z } from 'zod';
import { phoneSchema } from './auth.js';
import { WEEKDAYS, type Weekday } from './shops.js';
import { addDaysToDate, indiaClock, indiaDate, indiaDayStart } from './time.js';

/**
 * Appointments: a token system for clinics, car washes, salons (U-35 – U-37,
 * S-21 – S-23). Part of packages that include Appointments.
 *
 * A shop runs one or more **queues**: one per doctor of a clinic, salon chair
 * or car-wash bay (at most the package's `maxAppointmentQueues`). Each queue
 * has its own weekly sessions and its own token numbers; the customer picks a
 * queue, then a session. Everything below happens per queue.
 *
 * The queue sets sessions per weekday (e.g. 9:00–11:00 and 14:00–17:00) and the
 * minutes per person. Each session has `length ÷ minutes` tokens, numbered on
 * through the day: at 6 minutes, 9–11 gives #1–#20 and 14–17 gives #21–#50.
 * A customer picks a session and gets the lowest free number; they see only a
 * time window around it ("9:45–10:30 AM"), never the exact time. Walk-ins the
 * shop adds may go past the limit as extra tokens E1, E2 … after the session's
 * last token.
 */

export const APPOINTMENT_LIMITS = {
  /** Active tokens a customer can hold at one shop on one day. */
  PER_USER_PER_SHOP_PER_DAY: 2,
  /**
   * Upcoming tokens a customer can hold at one shop across all days, so one
   * account can't fill a shop's booking window (token squatting, audit N2).
   */
  UPCOMING_PER_USER_PER_SHOP: 3,
  /** Booking attempts per customer per hour. */
  BOOKINGS_PER_HOUR: 10,
  /** Availability look-ups per IP per minute. */
  LOOKUPS_PER_MINUTE: 60,
  SESSIONS_PER_DAY: 4,
  MIN_MINUTES: 2,
  MAX_MINUTES: 240,
  MAX_DAYS_AHEAD: 30,
  NAME_MAX: 60,
  REASON_MAX: 200,
  QUEUE_NAME_MAX: 60,
  QUEUE_SUBTITLE_MAX: 80,
  /** Days one close or reopen can cover (a doctor's leave). */
  CLOSE_RANGE_MAX_DAYS: 31,
  /** The window shown to customers: this many minutes either side, rounded to quarter hours. */
  WINDOW_MARGIN_MIN: 15,
  PAGE_SIZE: 20,
} as const;

// ─── Schedule ───────────────────────────────────────────────────────

const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use 24-hour HH:MM');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h! * 60 + m!;
}

/** One session: from `start` to `end`, `minutes` per person. */
export const appointmentSessionSchema = z
  .object({
    start: hhmm,
    end: hhmm,
    minutes: z
      .number()
      .int()
      .min(APPOINTMENT_LIMITS.MIN_MINUTES)
      .max(APPOINTMENT_LIMITS.MAX_MINUTES),
  })
  .refine((s) => s.start < s.end, { message: 'The session must end after it starts' })
  .refine((s) => toMinutes(s.end) - toMinutes(s.start) >= s.minutes, {
    message: 'The session is shorter than the time for one person',
  });
export type AppointmentSessionInput = z.infer<typeof appointmentSessionSchema>;

const daySessions = z
  .array(appointmentSessionSchema)
  .max(APPOINTMENT_LIMITS.SESSIONS_PER_DAY)
  .refine(
    (list) => {
      const sorted = [...list].sort((a, b) => a.start.localeCompare(b.start));
      return sorted.every((s, i) => i === 0 || sorted[i - 1]!.end <= s.start);
    },
    { message: 'Sessions overlap' },
  );

/** Sessions per weekday; an empty day has no bookings. */
export const appointmentScheduleSchema = z.object({
  mon: daySessions.default([]),
  tue: daySessions.default([]),
  wed: daySessions.default([]),
  thu: daySessions.default([]),
  fri: daySessions.default([]),
  sat: daySessions.default([]),
  sun: daySessions.default([]),
});
export type AppointmentSchedule = z.infer<typeof appointmentScheduleSchema>;

export const EMPTY_APPOINTMENT_SCHEDULE: AppointmentSchedule = {
  mon: [],
  tue: [],
  wed: [],
  thu: [],
  fri: [],
  sat: [],
  sun: [],
};

export function scheduleHasSessions(schedule: AppointmentSchedule | null): boolean {
  return !!schedule && WEEKDAYS.some((d) => schedule[d].length > 0);
}

// ─── Token maths ────────────────────────────────────────────────────

export interface PlannedSession {
  /** "HH:MM", India time. */
  start: string;
  end: string;
  minutes: number;
  /** The session's first token number; numbers run on through the day. */
  firstToken: number;
  tokenCount: number;
}

/** Tokens in a session: whole people only (9–11 at 7 minutes = 17). */
export function sessionTokenCount(s: { start: string; end: string; minutes: number }): number {
  return Math.floor((toMinutes(s.end) - toMinutes(s.start)) / s.minutes);
}

/** A weekday's sessions in time order, numbered on through the day. */
export function planDaySessions(
  sessions: readonly { start: string; end: string; minutes: number }[],
): PlannedSession[] {
  let next = 1;
  return [...sessions]
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((s) => {
      const tokenCount = sessionTokenCount(s);
      const planned = {
        start: s.start,
        end: s.end,
        minutes: s.minutes,
        firstToken: next,
        tokenCount,
      };
      next += tokenCount;
      return planned;
    });
}

/** The weekday of an India calendar date ("YYYY-MM-DD"). */
export function weekdayOf(date: string): Weekday {
  return indiaClock(indiaDayStart(date)).day;
}

/** The instant a "HH:MM" India time on an India date happens. */
export function indiaDateTime(date: string, time: string): Date {
  return new Date(indiaDayStart(date).getTime() + toMinutes(time) * 60_000);
}

/**
 * When a token is planned (the shop sees this; customers see the window).
 * Numbered tokens: the session start plus one slot per token before it.
 * Extras: after the session's end, one slot each (E1 at the end time).
 */
export function tokenTime(
  session: { startsAt: Date; endsAt: Date; minutes: number; firstToken: number },
  token: { number: number; isExtra: boolean },
): Date {
  const slots = token.isExtra ? token.number - 1 : token.number - session.firstToken;
  const base = token.isExtra ? session.endsAt : session.startsAt;
  return new Date(base.getTime() + slots * session.minutes * 60_000);
}

const QUARTER = 15 * 60_000;

/**
 * The window a customer sees: 15 minutes either side of the planned time,
 * widened to quarter hours, never before the session starts, and (for
 * numbered tokens) never after it ends. #13 at 10:12 → 9:45–10:30.
 * India time is UTC+5:30, so quarter hours line up in both.
 */
export function tokenWindow(
  expectedAt: Date,
  session: { startsAt: Date; endsAt: Date },
  isExtra: boolean,
): { from: Date; to: Date } {
  const margin = APPOINTMENT_LIMITS.WINDOW_MARGIN_MIN * 60_000;
  let from = Math.floor((expectedAt.getTime() - margin) / QUARTER) * QUARTER;
  let to = Math.ceil((expectedAt.getTime() + margin) / QUARTER) * QUARTER;
  from = Math.max(from, session.startsAt.getTime());
  if (!isExtra) to = Math.min(to, session.endsAt.getTime());
  return { from: new Date(from), to: new Date(to) };
}

/** "#13", or "E2" for an extra token. */
export function tokenLabel(token: { number: number; isExtra: boolean }): string {
  return token.isExtra ? `E${token.number}` : `#${token.number}`;
}

// ─── Booking window and access ─────────────────────────────────────

export const AppointmentWindowMode = {
  /** The next N days, today included. */
  DAYS: 'days',
  /** Until the last day of this month. */
  MONTH_END: 'month_end',
} as const;
export type AppointmentWindowMode =
  (typeof AppointmentWindowMode)[keyof typeof AppointmentWindowMode];

/** The last India date customers can book ("Bookings open till …"), before closed days are skipped. */
export function bookingWindowEnd(
  mode: AppointmentWindowMode,
  daysAhead: number,
  now: Date = new Date(),
): string {
  const today = indiaDate(now);
  if (mode === 'month_end') {
    const [y, m] = today.split('-').map(Number);
    const last = new Date(Date.UTC(y!, m, 0)).getUTCDate();
    return `${today.slice(0, 8)}${String(last).padStart(2, '0')}`;
  }
  return addDaysToDate(today, Math.max(daysAhead, 1) - 1);
}

export type AppointmentsUnavailableReason = 'package' | 'off' | 'no_sessions' | 'shop_not_live';

/**
 * Whether a shop takes bookings: it is live, its package includes
 * Appointments (billing sets `appointmentsUntil`), the owner switched bookings
 * on, and at least one bookable queue has a session. `queues` are the shop's
 * bookable queues (`queueBookable`). Tokens already given out stay valid
 * whatever happens later.
 */
export function appointmentsAccess(
  shop: { status: string; appointmentsUntil: Date | string | null },
  settings: { enabled: boolean } | null,
  queues: readonly { schedule: AppointmentSchedule | null }[],
  now: Date = new Date(),
): { open: boolean; reason: AppointmentsUnavailableReason | null } {
  if (!appointmentsPackageActive(shop, now)) return { open: false, reason: 'package' };
  if (shop.status !== 'live') return { open: false, reason: 'shop_not_live' };
  if (!settings?.enabled) return { open: false, reason: 'off' };
  if (!queues.some((q) => scheduleHasSessions(q.schedule))) {
    return { open: false, reason: 'no_sessions' };
  }
  return { open: true, reason: null };
}

/**
 * A queue customers can book: switched on by the owner, inside the package's
 * queue limit and not deleted. (It also needs sessions to show any.)
 */
export function queueBookable(q: {
  active: boolean;
  disabledAt: Date | string | null;
  archivedAt: Date | string | null;
}): boolean {
  return q.active && q.disabledAt == null && q.archivedAt == null;
}

/** The shop's package includes Appointments and is paid (billing sets the date). */
export function appointmentsPackageActive(
  shop: { appointmentsUntil: Date | string | null },
  now: Date = new Date(),
): boolean {
  return shop.appointmentsUntil != null && new Date(shop.appointmentsUntil) > now;
}

// ─── Status ─────────────────────────────────────────────────────────

export const AppointmentStatus = {
  /** Waiting for the shop (manual approval); holds its token. */
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
  COMPLETED: 'completed',
  NO_SHOW: 'no_show',
} as const;
export type AppointmentStatus = (typeof AppointmentStatus)[keyof typeof AppointmentStatus];

/** What the shop can move a booking to. Nothing moves back. */
export const APPOINTMENT_TRANSITIONS: Readonly<
  Record<AppointmentStatus, readonly AppointmentStatus[]>
> = {
  pending: ['confirmed', 'rejected', 'cancelled'],
  confirmed: ['completed', 'no_show', 'cancelled'],
  rejected: [],
  cancelled: [],
  completed: [],
  no_show: [],
};

export function canMoveAppointment(from: AppointmentStatus, to: AppointmentStatus): boolean {
  return APPOINTMENT_TRANSITIONS[from].includes(to);
}

/** These hold their token number; cancelled and rejected numbers are given out again. */
export const TOKEN_HOLDING_STATUSES: readonly AppointmentStatus[] = [
  'pending',
  'confirmed',
  'completed',
  'no_show',
];

/** Still to come: count towards the customer's limit. */
export const UPCOMING_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = ['pending', 'confirmed'];

export const AppointmentActor = { CUSTOMER: 'customer', SHOP: 'shop', SYSTEM: 'system' } as const;
export type AppointmentActor = (typeof AppointmentActor)[keyof typeof AppointmentActor];

// ─── Requests ───────────────────────────────────────────────────────

const personName = z.string().trim().min(2).max(APPOINTMENT_LIMITS.NAME_MAX);
const reason = z.string().trim().min(3).max(APPOINTMENT_LIMITS.REASON_MAX);

/** PUT /shop/appointments/settings (owner). */
export const updateAppointmentSettingsSchema = z
  .object({
    enabled: z.boolean(),
    /** true = bookings are confirmed at once; false = the shop approves each. */
    autoApprove: z.boolean(),
    windowMode: z.enum(AppointmentWindowMode),
    daysAhead: z.number().int().min(1).max(APPOINTMENT_LIMITS.MAX_DAYS_AHEAD),
  })
  .partial()
  .refine((s) => Object.keys(s).length > 0, { message: 'Nothing to change' });
export type UpdateAppointmentSettingsInput = z.input<typeof updateAppointmentSettingsSchema>;

/** PUT /shop/appointments/queues/:id/schedule (owner, and staff who handle the queue). */
export const updateAppointmentScheduleSchema = z.object({ schedule: appointmentScheduleSchema });
export type UpdateAppointmentScheduleInput = z.input<typeof updateAppointmentScheduleSchema>;

const queueName = z.string().trim().min(2).max(APPOINTMENT_LIMITS.QUEUE_NAME_MAX);
const queueSubtitle = z.string().trim().min(1).max(APPOINTMENT_LIMITS.QUEUE_SUBTITLE_MAX);

/**
 * POST /shop/appointments/queues (owner): a doctor, chair or bay. At most the
 * package's `maxAppointmentQueues` (PLAN_LIMIT_REACHED { resource: 'appointment_queue' }).
 */
export const createAppointmentQueueSchema = z.object({
  /** "Dr. Meera", "Chair 2", "Bay 1". */
  name: queueName,
  /** "ENT · MBBS, MS": shown under the name. */
  subtitle: queueSubtitle.optional(),
  schedule: appointmentScheduleSchema.optional(),
});
export type CreateAppointmentQueueInput = z.input<typeof createAppointmentQueueSchema>;

/** PATCH /shop/appointments/queues/:id (owner). */
export const updateAppointmentQueueSchema = z
  .object({
    name: queueName,
    subtitle: queueSubtitle.nullable(),
    /** Off = hidden from customers and no new bookings; tokens already given stay. */
    active: z.boolean(),
    sortOrder: z.number().int().min(0).max(100),
    /**
     * Staff logins (ShopStaff ids) who handle this queue: they see only the
     * queues they are on. A login on no queue sees every queue.
     */
    staffIds: z.array(z.uuid()).max(20),
  })
  .partial()
  .refine((q) => Object.keys(q).length > 0, { message: 'Nothing to change' });
export type UpdateAppointmentQueueInput = z.input<typeof updateAppointmentQueueSchema>;

/** GET /browse/shops/:slug/appointments?queueId=&date= (first queue and today when left out). */
export const appointmentAvailabilityQuerySchema = z.object({
  queueId: z.uuid().optional(),
  date: isoDate.optional(),
});

/** POST /appointments: the customer books a token. */
export const bookAppointmentSchema = z.object({
  shopId: z.uuid(),
  /** The doctor, chair or bay (availability lists them). */
  queueId: z.uuid(),
  date: isoDate,
  /** The session's start, "HH:MM". */
  sessionStart: hhmm,
  /** Who is coming: may be someone else than the account holder. */
  name: personName,
  phone: phoneSchema,
});
export type BookAppointmentInput = z.input<typeof bookAppointmentSchema>;

export const customerAppointmentQuerySchema = z.object({
  when: z.enum(['upcoming', 'past']).default('upcoming'),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(APPOINTMENT_LIMITS.PAGE_SIZE),
});

export const cancelAppointmentSchema = z.object({ reason: reason.optional() });
export type CancelAppointmentInput = z.input<typeof cancelAppointmentSchema>;

/** GET /shop/appointments?date=&queueId= (today and every queue the login handles when left out). */
export const shopAppointmentDayQuerySchema = z.object({
  date: isoDate.optional(),
  queueId: z.uuid().optional(),
});

/** POST /shop/appointments: a walk-in or phone booking the shop adds (confirmed at once). */
export const addOfflineAppointmentSchema = z.object({
  queueId: z.uuid(),
  date: isoDate,
  sessionStart: hhmm,
  name: personName,
  phone: phoneSchema.optional(),
  /** Give an extra token (E1, E2 …) when every token is taken. */
  extra: z.boolean().default(false),
});
export type AddOfflineAppointmentInput = z.input<typeof addOfflineAppointmentSchema>;

/** POST /shop/appointments/:id/status. Rejecting and cancelling need a reason the customer sees. */
export const updateAppointmentStatusSchema = z
  .object({
    status: z.enum(['confirmed', 'rejected', 'cancelled', 'completed', 'no_show']),
    reason: reason.optional(),
  })
  .refine((m) => !(m.status === 'rejected' || m.status === 'cancelled') || !!m.reason, {
    message: 'Tell the customer why',
    path: ['reason'],
  });
export type UpdateAppointmentStatusInput = z.input<typeof updateAppointmentStatusSchema>;

/**
 * Which sessions a close or reopen covers: one queue (`queueId`) or every
 * queue the login handles; one session (`sessionStart`), one day, or the days
 * `date` … `toDate` (a doctor's leave, at most CLOSE_RANGE_MAX_DAYS).
 */
const sessionRange = z.object({
  queueId: z.uuid().optional(),
  date: isoDate,
  /** Last day of a range (included). Not with `sessionStart`. */
  toDate: isoDate.optional(),
  sessionStart: hhmm.optional(),
});
type SessionRange = z.output<typeof sessionRange>;

function checkRange(r: SessionRange, ctx: z.RefinementCtx): void {
  if (!r.toDate) return;
  if (r.sessionStart) {
    ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'One session is on one day' });
  }
  const days = (Date.parse(r.toDate) - Date.parse(r.date)) / 86_400_000 + 1;
  if (days < 1) {
    ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'The last day is before the first' });
  } else if (days > APPOINTMENT_LIMITS.CLOSE_RANGE_MAX_DAYS) {
    ctx.addIssue({
      code: 'custom',
      path: ['toDate'],
      message: `At most ${APPOINTMENT_LIMITS.CLOSE_RANGE_MAX_DAYS} days at once`,
    });
  }
}

/** POST /shop/appointments/close: tokens in it are cancelled and the customers told the reason. */
export const closeAppointmentSessionSchema = sessionRange
  .extend({ reason: reason })
  .superRefine(checkRange);
export type CloseAppointmentSessionInput = z.input<typeof closeAppointmentSessionSchema>;

/** POST /shop/appointments/reopen. */
export const reopenAppointmentSessionSchema = sessionRange.superRefine(checkRange);
export type ReopenAppointmentSessionInput = z.input<typeof reopenAppointmentSessionSchema>;

// ─── Responses ──────────────────────────────────────────────────────

const iso = z.iso.datetime();
const timeWindow = z.object({ from: iso, to: iso });
const accessReason = z.enum(['package', 'off', 'no_sessions', 'shop_not_live']);

/** A queue (doctor, chair, bay) in the shop's settings. */
export const appointmentQueueSchema = z.object({
  id: z.string(),
  name: z.string(),
  subtitle: z.string().nullable(),
  schedule: appointmentScheduleSchema,
  sortOrder: z.number().int(),
  /** Switched on by the owner. */
  active: z.boolean(),
  /** Over the package's queue limit: no new bookings until the package allows it again. */
  overLimit: z.boolean(),
  /** Customers can book it now (bookings on, active, within the limit, has sessions). */
  open: z.boolean(),
  /** Staff logins (ShopStaff ids) who handle it; empty = only the owner and staff on no queue. */
  staffIds: z.array(z.string()),
  /** Coming days that already have tokens or closures: they keep their old sessions. */
  frozenDates: z.array(isoDate),
});
export type AppointmentQueue = z.infer<typeof appointmentQueueSchema>;

/** GET /shop/appointments/settings. Staff on some queues see only those. */
export const appointmentSettingsSchema = z.object({
  enabled: z.boolean(),
  autoApprove: z.boolean(),
  windowMode: z.enum(AppointmentWindowMode),
  daysAhead: z.number().int(),
  /** Customers can book now; otherwise why not. */
  open: z.boolean(),
  reason: accessReason.nullable(),
  /** The package includes Appointments until then (null = it doesn't). */
  packageActiveUntil: iso.nullable(),
  /** Queues the package allows (Package.maxAppointmentQueues). */
  queueLimit: z.number().int(),
  /** In display order. */
  queues: z.array(appointmentQueueSchema),
});
export type AppointmentSettings = z.infer<typeof appointmentSettingsSchema>;

export const SessionState = {
  OPEN: 'open',
  FULL: 'full',
  CLOSED: 'closed',
  /** Its last token's time has passed. */
  OVER: 'over',
} as const;
export type SessionState = (typeof SessionState)[keyof typeof SessionState];

export const publicAppointmentSessionSchema = z.object({
  start: z.string(),
  end: z.string(),
  minutes: z.number().int(),
  firstToken: z.number().int(),
  lastToken: z.number().int(),
  tokensLeft: z.number().int(),
  state: z.enum(SessionState),
});
export type PublicAppointmentSession = z.infer<typeof publicAppointmentSessionSchema>;

export const appointmentAvailabilitySchema = z.object({
  shop: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
  open: z.boolean(),
  reason: accessReason.nullable(),
  /**
   * The bookable queues (doctors, chairs, bays) in display order. With one
   * queue the picker can be skipped. `openTill` = its last day with sessions.
   */
  queues: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      subtitle: z.string().nullable(),
      openTill: isoDate.nullable(),
      /** Some day in the window has a session with tokens left. */
      bookable: z.boolean(),
    }),
  ),
  /** The queue the days and sessions below are for (null when closed). */
  queueId: z.string().nullable(),
  /** "Bookings open till" for that queue: the last day with sessions; null when closed. */
  openTill: isoDate.nullable(),
  /** Today … openTill; `bookable` = has an open session with tokens left. */
  days: z.array(z.object({ date: isoDate, bookable: z.boolean() })),
  date: isoDate,
  sessions: z.array(publicAppointmentSessionSchema),
});
export type AppointmentAvailability = z.infer<typeof appointmentAvailabilitySchema>;

const statusEnum = z.enum(AppointmentStatus);
const actorEnum = z.enum(AppointmentActor);

/** A booking as the customer sees it: the window, never the exact time. */
export const customerAppointmentSchema = z.object({
  id: z.string(),
  token: z.string(),
  tokenNumber: z.number().int(),
  isExtra: z.boolean(),
  shop: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    whatsapp: z.string().nullable(),
  }),
  /** The doctor, chair or bay. */
  queue: z.object({ id: z.string(), name: z.string(), subtitle: z.string().nullable() }),
  date: isoDate,
  session: z.object({ start: z.string(), end: z.string() }),
  window: timeWindow,
  status: statusEnum,
  cancelledBy: actorEnum.nullable(),
  reason: z.string().nullable(),
  name: z.string(),
  phone: z.string().nullable(),
  canCancel: z.boolean(),
  createdAt: iso,
});
export type CustomerAppointment = z.infer<typeof customerAppointmentSchema>;

export const customerAppointmentPageSchema = z.object({
  appointments: z.array(customerAppointmentSchema),
  nextCursor: z.string().nullable(),
});
export type CustomerAppointmentPage = z.infer<typeof customerAppointmentPageSchema>;

/** A booking on the shop's board: the exact planned time and the phone. */
export const shopAppointmentSchema = z.object({
  id: z.string(),
  token: z.string(),
  tokenNumber: z.number().int(),
  isExtra: z.boolean(),
  expectedAt: iso,
  window: timeWindow,
  name: z.string(),
  phone: z.string().nullable(),
  source: z.enum(['online', 'offline']),
  status: statusEnum,
  cancelledBy: actorEnum.nullable(),
  reason: z.string().nullable(),
  nextStatuses: z.array(statusEnum),
  createdAt: iso,
});
export type ShopAppointment = z.infer<typeof shopAppointmentSchema>;

export const shopAppointmentSessionSchema = z.object({
  start: z.string(),
  end: z.string(),
  minutes: z.number().int(),
  firstToken: z.number().int(),
  lastToken: z.number().int(),
  tokensLeft: z.number().int(),
  closed: z.boolean(),
  closedReason: z.string().nullable(),
  appointments: z.array(shopAppointmentSchema),
});
export type ShopAppointmentSession = z.infer<typeof shopAppointmentSessionSchema>;

export const shopAppointmentDaySchema = z.object({
  date: isoDate,
  /** Each queue the login handles (or the one asked for), in display order, with its sessions that day. */
  queues: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      subtitle: z.string().nullable(),
      active: z.boolean(),
      overLimit: z.boolean(),
      sessions: z.array(shopAppointmentSessionSchema),
    }),
  ),
  /** Menu badge: bookings waiting for approval in those queues, any day. */
  pending: z.number().int(),
});
export type ShopAppointmentDay = z.infer<typeof shopAppointmentDaySchema>;
