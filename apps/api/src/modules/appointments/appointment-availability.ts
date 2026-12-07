import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type AppointmentSchedule,
  type PublicAppointmentSession,
  TOKEN_HOLDING_STATUSES,
  tokenTime,
} from '@adsapp/shared';
import type Redis from 'ioredis';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { type DaySession, dbDate, plannedDay } from './appointment-days';
import { hhmm } from './appointment.mapper';

/**
 * How long a shop's booking window stays cached. Every booking, cancel,
 * status move, close and reopen clears it at once; the TTL only covers
 * changes made elsewhere (account deletion, the worker's expiry job).
 * A stale "tokens left" can't double-book: booking re-checks under a row lock.
 */
export const AVAILABILITY_CACHE_SECONDS = 10;

/** One key per shop, so the key space is bounded by the number of shops. */
export const availabilityKey = (shopId: string) => `appt:avail:${shopId}`;

/** The saved rows of a booking window: what the database knows, nothing derived. */
export interface AvailabilityWindow {
  from: string;
  to: string;
  /** Saved sessions by day (YYYY-MM-DD), in start order. Days without any aren't listed. */
  saved: Record<string, DaySession[]>;
  /** Token numbers held (not extra) by session id. */
  taken: Record<string, number[]>;
}

type Db = Pick<Prisma.TransactionClient, 'appointmentSession' | 'appointment'>;

/**
 * Every saved session from `from` to `to` and the tokens they hold: two
 * queries for the whole window, whatever its length (N1). Days without
 * saved sessions are planned from the schedule later, without the database.
 */
export async function loadWindow(
  db: Db,
  shopId: string,
  from: string,
  to: string,
): Promise<AvailabilityWindow> {
  const rows = await db.appointmentSession.findMany({
    where: { shopId, date: { gte: dbDate(from), lte: dbDate(to) } },
    orderBy: { startsAt: 'asc' },
    select: {
      id: true,
      date: true,
      startsAt: true,
      endsAt: true,
      minutes: true,
      firstToken: true,
      tokenCount: true,
      closedAt: true,
      closedReason: true,
    },
  });
  const held = rows.length
    ? await db.appointment.findMany({
        where: {
          sessionId: { in: rows.map((r) => r.id) },
          isExtra: false,
          status: { in: [...TOKEN_HOLDING_STATUSES] },
        },
        select: { sessionId: true, tokenNumber: true },
      })
    : [];

  const saved: Record<string, DaySession[]> = {};
  for (const { date, ...session } of rows) {
    (saved[date.toISOString().slice(0, 10)] ??= []).push(session);
  }
  const taken: Record<string, number[]> = {};
  for (const h of held) (taken[h.sessionId] ??= []).push(h.tokenNumber);
  return { from, to, saved, taken };
}

/** Each date's sessions as customers see them, from the loaded window. No database. */
export function windowDays(
  window: AvailabilityWindow,
  dates: string[],
  schedule: AppointmentSchedule,
  now: Date,
): { date: string; sessions: PublicAppointmentSession[] }[] {
  return dates.map((date) => {
    const sessions = window.saved[date] ?? plannedDay(schedule, date);
    return {
      date,
      sessions: sessions.map((s) =>
        sessionView(s, new Set(s.id ? (window.taken[s.id] ?? []) : []), now),
      ),
    };
  });
}

/** One session as customers see it (tokens left, full, closed, over). */
export function publicSession(
  s: DaySession,
  held: { sessionId: string; tokenNumber: number }[],
  now: Date,
): PublicAppointmentSession {
  const taken = new Set(held.filter((h) => h.sessionId === s.id).map((h) => h.tokenNumber));
  return sessionView(s, taken, now);
}

function sessionView(
  s: DaySession,
  taken: ReadonlySet<number>,
  now: Date,
): PublicAppointmentSession {
  let free = 0;
  let upcomingFree = 0;
  for (let n = s.firstToken; n < s.firstToken + s.tokenCount; n++) {
    if (taken.has(n)) continue;
    free++;
    if (tokenTime(s, { number: n, isExtra: false }) >= now) upcomingFree++;
  }
  const state = s.closedAt ? 'closed' : free === 0 ? 'full' : upcomingFree === 0 ? 'over' : 'open';
  return {
    start: hhmm(s.startsAt),
    end: hhmm(s.endsAt),
    minutes: s.minutes,
    firstToken: s.firstToken,
    lastToken: s.firstToken + s.tokenCount - 1,
    tokensLeft: state === 'open' ? upcomingFree : 0,
    state,
  };
}

/**
 * The booking window of a shop, cached in Valkey for a few seconds so a busy
 * booking page doesn't take the database pool (N1). Valkey errors fall back
 * to the database; clearing never throws, so it's safe after a commit.
 */
@Injectable()
export class AppointmentAvailabilityCache {
  private readonly logger = new Logger(AppointmentAvailabilityCache.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async window(shopId: string, from: string, to: string): Promise<AvailabilityWindow> {
    const key = availabilityKey(shopId);
    const hit = await this.read(key);
    if (hit && hit.from === from && hit.to === to) return hit;
    const fresh = await loadWindow(this.prisma, shopId, from, to);
    await this.redis
      .set(key, JSON.stringify(fresh), 'EX', AVAILABILITY_CACHE_SECONDS)
      .catch((e: unknown) => this.logger.warn(`Couldn't cache availability: ${String(e)}`));
    return fresh;
  }

  /** Call after any change to the shop's sessions or tokens has committed. */
  async forget(shopId: string): Promise<void> {
    await this.redis
      .del(availabilityKey(shopId))
      .catch((e: unknown) => this.logger.warn(`Couldn't clear availability: ${String(e)}`));
  }

  private async read(key: string): Promise<AvailabilityWindow | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? revive(JSON.parse(raw) as AvailabilityWindow) : null;
    } catch (e) {
      this.logger.warn(`Couldn't read cached availability: ${String(e)}`);
      return null;
    }
  }
}

/** JSON turns dates into strings; turn them back. */
function revive(w: AvailabilityWindow): AvailabilityWindow {
  const saved: Record<string, DaySession[]> = {};
  for (const [date, sessions] of Object.entries(w.saved)) {
    saved[date] = sessions.map((s) => ({
      ...s,
      startsAt: new Date(s.startsAt),
      endsAt: new Date(s.endsAt),
      closedAt: s.closedAt ? new Date(s.closedAt) : null,
    }));
  }
  return { ...w, saved };
}
