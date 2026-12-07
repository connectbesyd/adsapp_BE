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

/**
 * The sessions of a day. Once a day has saved sessions (its first token, or
 * a closure) they are what counts, whatever the schedule says now; otherwise
 * the schedule's plan for that weekday.
 */
export async function dayOf(
  db: Tx | Pick<Tx, 'appointmentSession'>,
  shopId: string,
  date: string,
  schedule: AppointmentSchedule,
): Promise<DaySession[]> {
  const saved = await db.appointmentSession.findMany({
    where: { shopId, date: dbDate(date) },
    orderBy: { startsAt: 'asc' },
  });
  return saved.length > 0 ? saved : plannedDay(schedule, date);
}

/**
 * Saves the day's sessions from the schedule if the day has none yet, so its
 * times and numbers stay fixed from now on. Safe to run in parallel: the
 * unique (shop, start) key keeps one row per session.
 */
export async function freezeDay(
  tx: Tx,
  shopId: string,
  date: string,
  schedule: AppointmentSchedule,
): Promise<void> {
  const existing = await tx.appointmentSession.count({ where: { shopId, date: dbDate(date) } });
  if (existing > 0) return;
  const planned = plannedDay(schedule, date);
  if (planned.length === 0) return;
  await tx.appointmentSession.createMany({
    data: planned.map((s) => ({
      shopId,
      date: dbDate(date),
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      minutes: s.minutes,
      firstToken: s.firstToken,
      tokenCount: s.tokenCount,
    })),
    skipDuplicates: true,
  });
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
 * Picks the token for a new booking, inside the caller's transaction (rule:
 * no double tokens). Saves the day if needed, locks the session row, then
 * takes the lowest number nobody holds whose time hasn't passed (cancelled
 * and rejected numbers are free again). When every number is taken the
 * shop may give an extra token: the lowest free E-number.
 */
export async function issueToken(
  tx: Tx,
  input: {
    shopId: string;
    date: string;
    sessionStart: string;
    schedule: AppointmentSchedule;
    now: Date;
    allowExtra: boolean;
    /** Shop side: report `canAddExtra` when full. */
    shopSide: boolean;
  },
): Promise<IssuedToken> {
  await freezeDay(tx, input.shopId, input.date, input.schedule);
  const startsAt = indiaDateTime(input.date, input.sessionStart);
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM appointment_sessions
    WHERE shop_id = ${input.shopId}::uuid AND starts_at = ${startsAt}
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
