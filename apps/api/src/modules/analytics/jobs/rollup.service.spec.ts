import type Redis from 'ioredis';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { CLOSED_KEY, RollupService } from './rollup.service';

describe('RollupService: which days it counts', () => {
  const prisma = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn().mockResolvedValue(0),
  };
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
    set: jest.fn((k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve('OK');
    }),
  };
  const service = new RollupService(prisma as unknown as PrismaService, redis as unknown as Redis);
  // 27 Nov 2026, 15:00 IST
  const now = new Date('2026-11-27T09:30:00Z');
  const lastDayWithTotals = (last: string | null) => prisma.$queryRaw.mockResolvedValue([{ last }]);

  beforeEach(() => {
    store.clear();
    prisma.$executeRaw.mockClear();
    prisma.$queryRaw.mockReset();
  });

  it('during the day counts today only, once yesterday is closed', async () => {
    store.set(CLOSED_KEY, '2026-11-26');
    await expect(service.run(now)).resolves.toEqual({ days: ['2026-11-27'], closed: null });
    // One statement for shops and one for offers.
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(2);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('just after midnight recounts yesterday too, and closes it after 30 minutes', async () => {
    store.set(CLOSED_KEY, '2026-11-26');
    // 00:15 IST on 28 Nov: late events of the 27th may still come in.
    const early = await service.run(new Date('2026-11-27T18:45:00Z'));
    expect(early).toEqual({ days: ['2026-11-27', '2026-11-28'], closed: null });
    // 00:30 IST: counted once more, then closed.
    const closing = await service.run(new Date('2026-11-27T19:00:00Z'));
    expect(closing).toEqual({ days: ['2026-11-27', '2026-11-28'], closed: '2026-11-27' });
    // 00:45 IST: today only.
    const later = await service.run(new Date('2026-11-27T19:15:00Z'));
    expect(later.days).toEqual(['2026-11-28']);
  });

  it('without the marker, recounts the last day with totals and the day before', async () => {
    lastDayWithTotals('2026-11-27');
    const { days, closed } = await service.run(now);
    expect(days).toEqual(['2026-11-26', '2026-11-27']);
    expect(closed).toBe('2026-11-26');
  });

  it('counts yesterday and today on a new database with no totals yet', async () => {
    lastDayWithTotals(null);
    await expect(service.run(now)).resolves.toMatchObject({ days: ['2026-11-26', '2026-11-27'] });
  });

  it('after the worker was down, catches up from the day after the last closed day', async () => {
    store.set(CLOSED_KEY, '2026-11-22');
    const { days } = await service.run(now);
    expect(days).toEqual(['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(10);
  });

  it('catches up at most 7 days back after a long outage', async () => {
    store.set(CLOSED_KEY, '2026-10-01');
    const { days } = await service.run(now);
    expect(days[0]).toBe('2026-11-20');
    expect(days.at(-1)).toBe('2026-11-27');
    expect(days).toHaveLength(8);
  });
});
