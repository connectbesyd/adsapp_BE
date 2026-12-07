import { EMPTY_APPOINTMENT_SCHEDULE, indiaDateTime } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { NotifierService } from '../notifications/notifier.service';
import { AppointmentAvailabilityCache, availabilityKey } from './appointment-availability';
import { AppointmentsService } from './appointments.service';

const TODAY = '2026-12-02'; // Wednesday
const NOW = indiaDateTime(TODAY, '07:30');
const morning = [{ start: '09:00', end: '11:00', minutes: 6 }]; // tokens #1 – #20
const schedule = Object.fromEntries(
  Object.keys(EMPTY_APPOINTMENT_SCHEDULE).map((day) => [day, morning]),
) as typeof EMPTY_APPOINTMENT_SCHEDULE;

interface Held {
  sessionId: string;
  tokenNumber: number;
  isExtra: boolean;
  status: string;
}

/** A saved 09:00–11:00 session on `date`. */
const saved = (id: string, date: string, over: Record<string, unknown> = {}) => ({
  id,
  shopId: 's1',
  date: new Date(`${date}T00:00:00Z`),
  startsAt: indiaDateTime(date, '09:00'),
  endsAt: indiaDateTime(date, '11:00'),
  minutes: 6,
  firstToken: 1,
  tokenCount: 20,
  closedAt: null as Date | null,
  closedReason: null as string | null,
  ...over,
});
const tokens = (sessionId: string, numbers: number[], status = 'confirmed'): Held[] =>
  numbers.map((tokenNumber) => ({ sessionId, tokenNumber, isExtra: false, status }));
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

/** In-memory Valkey: just enough of get / set EX / del. */
function fakeRedis() {
  const store = new Map<string, string>();
  return {
    store,
    get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
    set: jest.fn((k: string, v: string) => Promise.resolve(void store.set(k, v))),
    del: jest.fn((k: string) => Promise.resolve(Number(store.delete(k)))),
  };
}

function setup() {
  const sessions = [
    saved('d2', TODAY), // tokens #1 and #2 taken
    saved('d3', '2026-12-03', { closedAt: NOW, closedReason: 'Holiday' }),
    saved('d4', '2026-12-04'), // every token taken
  ];
  const held: Held[] = [
    ...tokens('d2', [1, 2]),
    ...tokens('d2', [5], 'cancelled'), // cancelled numbers are free again
    ...tokens('d4', range(1, 20)),
  ];
  const shop = {
    id: 's1',
    name: 'City Clinic',
    slug: 'city-clinic',
    status: 'live',
    ownerId: 'owner',
    appointmentsUntil: new Date(NOW.getTime() + 60 * 86_400_000),
    staff: [],
  };
  const settings = { enabled: true, autoApprove: true, windowMode: 'days', daysAhead: 30, schedule };

  type Where = { sessionId: string | { in: string[] }; status: { in: string[] }; isExtra?: boolean };
  const findHeld = jest.fn(({ where }: { where: Where }) => {
    const ids = typeof where.sessionId === 'string' ? [where.sessionId] : where.sessionId.in;
    return Promise.resolve(
      held.filter(
        (h) =>
          ids.includes(h.sessionId) &&
          where.status.in.includes(h.status) &&
          (where.isExtra === undefined || h.isExtra === where.isExtra),
      ),
    );
  });
  const findSessions = jest.fn(({ where }: { where: { date: { gte: Date; lte: Date } } }) =>
    Promise.resolve(sessions.filter((s) => s.date >= where.date.gte && s.date <= where.date.lte)),
  );

  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'd2' }]),
    appointmentSession: {
      count: jest.fn().mockResolvedValue(1),
      createMany: jest.fn(),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(sessions[0])),
    },
    appointment: {
      count: jest.fn().mockResolvedValue(0),
      findMany: findHeld,
      create: jest.fn(({ data }: { data: Held & Record<string, unknown> }) => {
        held.push({ ...data });
        return Promise.resolve({
          ...data,
          id: 'new',
          cancelledBy: null,
          statusReason: null,
          createdAt: NOW,
          updatedAt: NOW,
          session: { startsAt: sessions[0]!.startsAt, endsAt: sessions[0]!.endsAt },
          shop: { id: 's1', name: shop.name, slug: shop.slug, whatsapp: null },
        });
      }),
    },
  };
  const prisma = {
    shop: {
      findFirst: jest.fn(() => Promise.resolve(shop)),
      findUnique: jest.fn(() => Promise.resolve(shop)),
    },
    appointmentSettings: { findUnique: jest.fn(() => Promise.resolve(settings)) },
    appointmentSession: { findMany: findSessions },
    appointment: { findMany: findHeld },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const redis = fakeRedis();
  const cache = new AppointmentAvailabilityCache(
    prisma as unknown as PrismaService,
    redis as unknown as Redis,
  );
  const service = new AppointmentsService(
    prisma as unknown as PrismaService,
    { consume: jest.fn(), consumePerIp: jest.fn() } as unknown as RateLimitService,
    { notify: jest.fn() } as unknown as NotifierService,
    cache,
  );
  /** Database calls made by an availability request (shop, settings, sessions, tokens). */
  const dbCalls = () =>
    prisma.shop.findFirst.mock.calls.length +
    prisma.appointmentSettings.findUnique.mock.calls.length +
    findSessions.mock.calls.length +
    findHeld.mock.calls.length;
  return { service, redis, dbCalls, findSessions, findHeld };
}

describe('AppointmentsService.availability (U-35, audit N1)', () => {
  it('a 30-day window takes at most 4 queries, not one or two per day', async () => {
    const { service, dbCalls, findSessions } = setup();
    const res = await service.availability('city-clinic', undefined, '1.2.3.4', NOW);
    expect(res.days).toHaveLength(30); // today and the next 29 days
    expect(dbCalls()).toBeLessThanOrEqual(4);
    expect(findSessions).toHaveBeenCalledTimes(1);
  });

  it('a day with saved sessions counts its held tokens (cancelled ones are free)', async () => {
    const { service } = setup();
    const res = await service.availability('city-clinic', TODAY, null, NOW);
    expect(res.sessions).toEqual([
      {
        start: '09:00',
        end: '11:00',
        minutes: 6,
        firstToken: 1,
        lastToken: 20,
        tokensLeft: 18,
        state: 'open',
      },
    ]);
  });

  it('a day without saved sessions is planned from the weekly schedule', async () => {
    const { service } = setup();
    const res = await service.availability('city-clinic', '2026-12-05', null, NOW);
    expect(res.sessions).toMatchObject([{ start: '09:00', tokensLeft: 20, state: 'open' }]);
    expect(res.days.find((d) => d.date === '2026-12-05')?.bookable).toBe(true);
  });

  it('closed and full sessions: no tokens left, the day not bookable', async () => {
    const { service } = setup();
    const closed = await service.availability('city-clinic', '2026-12-03', null, NOW);
    expect(closed.sessions).toMatchObject([{ state: 'closed', tokensLeft: 0 }]);
    const full = await service.availability('city-clinic', '2026-12-04', null, NOW);
    expect(full.sessions).toMatchObject([{ state: 'full', tokensLeft: 0 }]);
    expect(full.days.slice(0, 4).map((d) => d.bookable)).toEqual([true, false, false, true]);
  });

  it("a session whose free tokens' times have all passed is over", async () => {
    const { service } = setup();
    const res = await service.availability(
      'city-clinic',
      TODAY,
      null,
      indiaDateTime(TODAY, '11:30'),
    );
    expect(res.sessions).toMatchObject([{ state: 'over', tokensLeft: 0 }]);
    expect(res.days[0]).toEqual({ date: TODAY, bookable: false });
  });

  it('a second request within the TTL reads the window from Valkey', async () => {
    const { service, redis, findSessions, findHeld } = setup();
    const first = await service.availability('city-clinic', TODAY, null, NOW);
    const second = await service.availability('city-clinic', TODAY, null, NOW);
    expect(second).toEqual(first);
    expect(findSessions).toHaveBeenCalledTimes(1);
    expect(findHeld).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(availabilityKey('s1'), expect.any(String), 'EX', 10);
  });

  it('booking clears the cache: the next request shows one token fewer', async () => {
    const { service, redis } = setup();
    const before = await service.availability('city-clinic', TODAY, null, NOW);
    expect(before.sessions[0]?.tokensLeft).toBe(18);
    const booked = await service.book(
      'u1',
      { shopId: 's1', date: TODAY, sessionStart: '09:00', name: 'Ravi', phone: '+919000000001' },
      NOW,
    );
    expect(booked.token).toBe('#3');
    expect(redis.del).toHaveBeenCalledWith(availabilityKey('s1'));
    const after = await service.availability('city-clinic', TODAY, null, NOW);
    expect(after.sessions[0]?.tokensLeft).toBe(17);
  });

  it('works without Valkey: errors fall back to the database', async () => {
    const { service, redis } = setup();
    redis.get.mockRejectedValueOnce(new Error('down'));
    redis.set.mockRejectedValueOnce(new Error('down'));
    const res = await service.availability('city-clinic', TODAY, null, NOW);
    expect(res.sessions[0]?.tokensLeft).toBe(18);
  });
});
