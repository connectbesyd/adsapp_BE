import { HttpStatus } from '@nestjs/common';
import {
  type AppointmentSchedule,
  appointmentScheduleSchema,
  EMPTY_APPOINTMENT_SCHEDULE,
  ErrorCode,
  indiaDateTime,
  planDaySessions,
  TOKEN_HOLDING_STATUSES,
  tokenTime,
  weekdayOf,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/** A session of one day: saved (has an id) or still only planned from the schedule. */
export interface DaySession {
  id: string | null;
  startsAt: Date;
  endsAt: Date;
  minutes: number;
  firstToken: number;
  tokenCount: number;
  closedAt: Date | null;
  closedReason: string | null;
}

/** `@db.Date` columns take UTC midnight of the calendar day. */
export function dbDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function readSchedule(json: unknown): AppointmentSchedule {
  const parsed = appointmentScheduleSchema.safeParse(json);
  return parsed.success ? parsed.data : EMPTY_APPOINTMENT_SCHEDULE;
}

/** The day's sessions from the weekly schedule, numbered on through the day. */
export function plannedDay(schedule: AppointmentSchedule, date: string): DaySession[] {
  return planDaySessions(schedule[weekdayOf(date)]).map((s) => ({
    id: null,
    startsAt: indiaDateTime(date, s.start),
    endsAt: indiaDateTime(date, s.end),
    minutes: s.minutes,
    firstToken: s.firstToken,
    tokenCount: s.tokenCount,
    closedAt: null,
    closedReason: null,
  }));
}

/** A queue's identity and weekly schedule: what a day is planned from. */
export interface QueuePlan {
  id: string;
  shopId: string;
  schedule: AppointmentSchedule;
}

/**
 * The sessions of each queue on a day. Once a queue's day has saved sessions
 * (its first token, or a closure) they are what counts, whatever the schedule
 * says now; otherwise the schedule's plan for that weekday. One query for all
 * the queues.
 */
export async function daysOf(
  db: Tx | Pick<Tx, 'appointmentSession'>,
  queues: readonly QueuePlan[],
  date: string,
): Promise<Map<string, DaySession[]>> {
  const saved = queues.length
    ? await db.appointmentSession.findMany({
        where: { queueId: { in: queues.map((q) => q.id) }, date: dbDate(date) },
        orderBy: { startsAt: 'asc' },
      })
    : [];
  const byQueue = new Map<string, DaySession[]>();
  for (const s of saved) byQueue.set(s.queueId, [...(byQueue.get(s.queueId) ?? []), s]);
  for (const q of queues) {
    if (!byQueue.has(q.id)) byQueue.set(q.id, plannedDay(q.schedule, date));
  }
  return byQueue;
}

/**
 * Saves a queue's sessions from its schedule for each of `dates` that has
 * none yet, so their times and numbers stay fixed from now on. Two queries
 * whatever the number of days. Safe to run in parallel: the unique
 * (queue, start) key keeps one row per session.
 */
export async function freezeDays(tx: Tx, queue: QueuePlan, dates: readonly string[]): Promise<void> {
  if (dates.length === 0) return;
  const existing = await tx.appointmentSession.findMany({
    where: { queueId: queue.id, date: { in: dates.map(dbDate) } },
    select: { date: true },
    distinct: ['date'],
  });
  const done = new Set(existing.map((e) => e.date.toISOString().slice(0, 10)));
  const data = dates
    .filter((d) => !done.has(d))
    .flatMap((date) =>
      plannedDay(queue.schedule, date).map((s) => ({
        shopId: queue.shopId,
        queueId: queue.id,
        date: dbDate(date),
        startsAt: s.startsAt,
        endsAt: s.endsAt,
        minutes: s.minutes,
        firstToken: s.firstToken,
        tokenCount: s.tokenCount,
      })),
    );
  if (data.length > 0) await tx.appointmentSession.createMany({ data, skipDuplicates: true });
}

export interface IssuedToken {
  session: DaySession & { id: string };
  tokenNumber: number;
  isExtra: boolean;
  expectedAt: Date;
}

const unavailable = (reason: string, message: string) =>
  new AppError(ErrorCode.SESSION_UNAVAILABLE, message, HttpStatus.CONFLICT, { reason });

/**
 * Picks the token for a new booking in one queue, inside the caller's
 * transaction (rule: no double tokens). Saves the day if needed, locks the session row, then
 * takes the lowest number nobody holds whose time hasn't passed (cancelled
 * and rejected numbers are free again). When every number is taken the
 * shop may give an extra token: the lowest free E-number.
 */
export async function issueToken(
  tx: Tx,
  input: {
    queue: QueuePlan;
    date: string;
    sessionStart: string;
    now: Date;
    allowExtra: boolean;
    /** Shop side: report `canAddExtra` when full. */
    shopSide: boolean;
  },
): Promise<IssuedToken> {
  // FOR SHARE: bookings run side by side, but a queue being deleted waits for them (and they for it).
  const [queue] = await tx.$queryRaw<{ active: boolean; disabled_at: Date | null }[]>`
    SELECT active, disabled_at FROM appointment_queues
    WHERE id = ${input.queue.id}::uuid AND archived_at IS NULL
    FOR SHARE`;
  // The shop may still add walk-ins to a queue it switched off; nobody to one over the package limit.
  if (!queue || queue.disabled_at || (!queue.active && !input.shopSide)) {
    throw unavailable('queue_unavailable', "This queue isn't taking bookings right now.");
  }
  await freezeDays(tx, input.queue, [input.date]);
  const startsAt = indiaDateTime(input.date, input.sessionStart);
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM appointment_sessions
    WHERE queue_id = ${input.queue.id}::uuid AND starts_at = ${startsAt}
    FOR UPDATE`;
  const id = locked[0]?.id;
  if (!id) throw unavailable('no_session', 'There is no session at that time on that day.');
  const session = await tx.appointmentSession.findUniqueOrThrow({ where: { id } });
  if (session.closedAt) {
    throw unavailable('closed', session.closedReason ?? 'This session is closed.');
  }

  const held = await tx.appointment.findMany({
    where: { sessionId: id, status: { in: [...TOKEN_HOLDING_STATUSES] } },
    select: { tokenNumber: true, isExtra: true },
  });
  const taken = new Set(held.filter((h) => !h.isExtra).map((h) => h.tokenNumber));
  let sawFree = false;
  for (let n = session.firstToken; n < session.firstToken + session.tokenCount; n++) {
    if (taken.has(n)) continue;
    sawFree = true;
    const expectedAt = tokenTime(session, { number: n, isExtra: false });
    if (expectedAt < input.now) continue; // its time has passed
    return { session, tokenNumber: n, isExtra: false, expectedAt };
  }

  if (!input.allowExtra) {
    if (sawFree && !input.shopSide) {
      throw unavailable('over', 'This session is over for today. Pick a later session.');
    }
    throw new AppError(
      ErrorCode.SESSION_FULL,
      'Every token of this session is taken. Pick another session.',
      HttpStatus.CONFLICT,
      { canAddExtra: input.shopSide },
    );
  }
  const extras = new Set(held.filter((h) => h.isExtra).map((h) => h.tokenNumber));
  let e = 1;
  while (extras.has(e)) e++;
  return {
    session,
    tokenNumber: e,
    isExtra: true,
    expectedAt: tokenTime(session, { number: e, isExtra: true }),
  };
}
