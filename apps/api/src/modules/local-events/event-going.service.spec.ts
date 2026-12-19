import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { EventGoingService } from './event-going.service';

describe("EventGoingService (I'm going, 19 Dec 2026)", () => {
  let liveEvent: { id: string } | null;
  let goingCount: number;
  let marked: boolean;
  const db = {
    localEvent: {
      findFirst: jest.fn(() => Promise.resolve(liveEvent)),
      findUnique: jest.fn(() => Promise.resolve({ goingCount })),
      update: jest.fn(() => {
        goingCount += 1;
        return Promise.resolve({});
      }),
    },
    eventGoing: {
      createMany: jest.fn(() => {
        const count = marked ? 0 : 1;
        marked = true;
        return Promise.resolve({ count });
      }),
      deleteMany: jest.fn(() => {
        const count = marked ? 1 : 0;
        marked = false;
        return Promise.resolve({ count });
      }),
      findUnique: jest.fn(() => Promise.resolve(marked ? { userId: 'u1' } : null)),
    },
    $executeRaw: jest.fn(() => {
      goingCount = Math.max(0, goingCount - 1);
      return Promise.resolve(1);
    }),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const rateLimit = { consume: jest.fn() };
  const service = new EventGoingService(
    prisma as unknown as PrismaService,
    rateLimit as unknown as RateLimitService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    liveEvent = { id: 'e1' };
    goingCount = 0;
    marked = false;
  });

  it('marks a live event once: a second tap changes nothing', async () => {
    await expect(service.go('u1', 'e1')).resolves.toEqual({ going: true, goingCount: 1 });
    await expect(service.go('u1', 'e1')).resolves.toEqual({ going: true, goingCount: 1 });
    expect(db.localEvent.update).toHaveBeenCalledTimes(1);
  });

  it('only counts live events that have not ended, of active posters', async () => {
    liveEvent = null;
    await expect(errorCode(service.go('u1', 'e1'))).resolves.toBe(ErrorCode.NOT_FOUND);
    const where = (db.localEvent.findFirst.mock.calls[0] as unknown as [{ where: object }])[0]
      .where;
    expect(where).toMatchObject({ id: 'e1', status: 'live', user: { status: 'active' } });
    expect(where).toHaveProperty('endsAt.gt');
    expect(db.eventGoing.createMany).not.toHaveBeenCalled();
  });

  it('takes it back once and never goes below zero', async () => {
    await service.go('u1', 'e1');
    await expect(service.notGoing('u1', 'e1')).resolves.toEqual({ going: false, goingCount: 0 });
    await expect(service.notGoing('u1', 'e1')).resolves.toEqual({ going: false, goingCount: 0 });
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('is rate limited per user, like likes', async () => {
    await service.go('u1', 'e1');
    await service.notGoing('u1', 'e1');
    expect(rateLimit.consume).toHaveBeenCalledTimes(2);
    expect(rateLimit.consume).toHaveBeenCalledWith('going:u1', 60, 60, expect.any(String));
  });
});
