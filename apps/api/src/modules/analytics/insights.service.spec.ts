import type { PrismaService } from '../../infra/prisma/prisma.service';
import { shopWithPackage } from '../../testing/package-row';
import { InsightsService, metric, window } from './insights.service';

const day = (d: string) => new Date(`${d}T00:00:00Z`);

describe('InsightsService (S-14, S-15)', () => {
  // 10:00 IST on 24 Nov 2026.
  const now = new Date('2026-11-24T04:30:00Z');

  it('uses India days: the last N days up to today, and the N days before', () => {
    expect(window(7, now)).toEqual({
      range: 7,
      from: '2026-11-18',
      to: '2026-11-24',
      prevFrom: '2026-11-11',
      prevTo: '2026-11-17',
    });
  });

  it('fills missing days with 0, totals the period and compares with the one before', () => {
    const w = window(7, now);
    const rows = [
      { date: day('2026-11-12'), visitors: 5 },
      { date: day('2026-11-18'), visitors: 4 },
      { date: day('2026-11-24'), visitors: 6 },
    ];
    const m = metric(rows, 'visitors', w);
    expect(m.series).toHaveLength(7);
    expect(m.series[0]).toEqual({ date: '2026-11-18', value: 4 });
    expect(m.series[1]).toEqual({ date: '2026-11-19', value: 0 });
    expect(m.total).toBe(10);
    expect(m.previousTotal).toBe(5);
    expect(m.changePercent).toBe(100);
    expect(metric([], 'visitors', w).changePercent).toBeNull();
  });

  it('on Free only followers and visitors; the other charts are locked (null)', async () => {
    const prisma = {
      shop: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ followerCount: 12, planCode: 'free' }),
        findUnique: jest.fn().mockResolvedValue(shopWithPackage('free')),
      },
      shopDailyStats: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = new InsightsService(prisma as unknown as PrismaService);
    const insights = await service.shop('s1', 30, now);
    expect(insights.allInsights).toBe(false);
    expect(insights.followerCount).toBe(12);
    expect(insights.metrics.visitors.series).toHaveLength(30);
    expect(insights.metrics.couponClicks).toBeNull();
    expect(insights.metrics.buyers).toBeNull();
  });
});
