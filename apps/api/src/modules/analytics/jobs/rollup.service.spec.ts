import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { RollupService } from './rollup.service';

describe('RollupService: which days it counts', () => {
  const prisma = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn().mockResolvedValue(0),
  };
  const service = new RollupService(prisma as unknown as PrismaService);
  // 27 Nov 2026, 15:00 IST
  const now = new Date('2026-11-27T09:30:00Z');
  const lastDayWithTotals = (last: string | null) => prisma.$queryRaw.mockResolvedValue([{ last }]);

  beforeEach(() => prisma.$executeRaw.mockClear());

  it('counts yesterday and today when it ran recently', async () => {
    lastDayWithTotals('2026-11-27');
    await expect(service.run(now)).resolves.toEqual({ days: ['2026-11-26', '2026-11-27'] });
    // One statement for shops and one for offers, per day.
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(4);
  });

  it('counts yesterday and today on a new database with no totals yet', async () => {
    lastDayWithTotals(null);
    await expect(service.run(now)).resolves.toEqual({ days: ['2026-11-26', '2026-11-27'] });
  });

  it('after the worker was down, recounts from the day before the last day with totals', async () => {
    // Last run was on 23 Nov; 23 Nov may be half counted and 22 Nov may have missed late events.
    lastDayWithTotals('2026-11-23');
    await expect(service.run(now)).resolves.toEqual({
      days: ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'],
    });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(12);
  });

  it('catches up at most 7 days back after a long outage', async () => {
    lastDayWithTotals('2026-10-01');
    const { days } = await service.run(now);
    expect(days[0]).toBe('2026-11-20');
    expect(days.at(-1)).toBe('2026-11-27');
    expect(days).toHaveLength(8);
  });

  it('uses India days: at 01:00 IST on 28 Nov, today is the 28th', async () => {
    // The first run of a new day has no row for it yet, so it also recounts the
    // day before yesterday once (the worker may have stopped early on the 27th).
    lastDayWithTotals('2026-11-27');
    const { days } = await service.run(new Date('2026-11-27T19:30:00Z'));
    expect(days).toEqual(['2026-11-26', '2026-11-27', '2026-11-28']);
    // From the next run on, the 28th has totals: back to yesterday and today.
    lastDayWithTotals('2026-11-28');
    const next = await service.run(new Date('2026-11-27T19:45:00Z'));
    expect(next.days).toEqual(['2026-11-27', '2026-11-28']);
  });
});
