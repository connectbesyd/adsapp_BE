import { DEFAULT_SHOP_TIMINGS, isOpenAt, type ShopTimings } from '@adsapp/shared';
import { feedScore, paginate, rank, rankByScore, roundPoint } from './browse-ranking';
import type { EventRow } from './event-queries';
import { firstName, rankEvents } from './events-browse.service';

describe('browse ranking (rule 1, PRD §4 priority ranking)', () => {
  const row = (id: string, distance_m: number, plan_code = 'basic', at = 0) => ({
    id,
    distance_m,
    // Priority ranking is a package flag; on by default only for Premium packages.
    priority: plan_code === 'premium',
    at: new Date(at),
  });

  it('sorts nearest first, with Premium shops leading inside each 1 km band only', () => {
    const rows = [
      row('basic-300m', 300),
      row('premium-900m', 900, 'premium'),
      row('basic-1.2km', 1200),
      row('premium-1.9km', 1900, 'premium'),
      row('free-100m', 100, 'free'),
    ];
    expect(rank(rows, 'distance', (r) => r.at).map((r) => r.id)).toEqual([
      'premium-900m',
      'free-100m',
      'basic-300m',
      'premium-1.9km',
      'basic-1.2km',
    ]);
  });

  it('sorts newest first when asked', () => {
    const rows = [row('old', 10, 'basic', 1000), row('new', 5000, 'basic', 9000)];
    expect(rank(rows, 'newest', (r) => r.at).map((r) => r.id)).toEqual(['new', 'old']);
  });

  describe('popular order (U-34, PRD §10 Feed ranking)', () => {
    const now = new Date('2026-11-27T12:00:00Z');
    const settings = { distanceKm: 5, freshnessDays: 7, premiumBoost: 1.5 };
    const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
    const post = (id: string, likes: number, km: number, age: number, boosted = false) => ({
      id,
      likes,
      distanceM: km * 1000,
      liveAt: daysAgo(age),
      boosted,
    });
    const order = (rows: ReturnType<typeof post>[], s = settings) =>
      rankByScore(rows, (r) => r, s, now).map((r) => r.id);

    it('matches the PRD example: more likes win, but far and old posts lose ground', () => {
      const rows = [
        post('E', 0, 0.3, 0),
        post('D', 12, 28, 1),
        post('C', 15, 1, 30),
        post('B', 2, 0.5, 0),
        post('A', 10, 2, 1),
      ];
      expect(order(rows)).toEqual(['A', 'B', 'C', 'D', 'E']);
      expect(feedScore(rows[4]!, settings, now)).toBeCloseTo(6.875, 2);
      expect(feedScore(rows[3]!, settings, now)).toBeCloseTo(2.727, 2);
    });

    it('10 likes at 2 km come before 2 likes at 500 m', () => {
      expect(order([post('near', 2, 0.5, 0), post('liked', 10, 2, 0)])).toEqual(['liked', 'near']);
    });

    it('Premium wins when likes are close but cannot buy the top spot', () => {
      expect(order([post('premium-0', 0, 1, 0, true), post('free-1', 1, 1, 0)])).toEqual([
        'free-1',
        'premium-0',
      ]);
      expect(order([post('free-3', 3, 1, 0), post('premium-2', 2, 1, 0, true)])).toEqual([
        'premium-2',
        'free-3',
      ]);
    });

    it('uses the admin settings, not constants', () => {
      const rows = [post('B', 2, 0.5, 0), post('D', 12, 28, 1)];
      expect(order(rows)).toEqual(['B', 'D']);
      expect(order(rows, { ...settings, distanceKm: 50 })).toEqual(['D', 'B']);
    });

    it('puts the nearer post first when scores are equal', () => {
      // 3 likes at 5 km and 1 like at 0 km both score 2.
      expect(order([post('far', 3, 5, 0), post('near', 1, 0, 0)])).toEqual(['near', 'far']);
    });
  });

  it('pages by 20 and says when more follow', () => {
    const rows = Array.from({ length: 45 }, (_, i) => i);
    expect(paginate(rows, 1)).toMatchObject({ page: 1, hasMore: true });
    expect(paginate(rows, 3)).toEqual({ items: [40, 41, 42, 43, 44], page: 3, hasMore: false });
  });

  it('rounds the location to a ~1 km grid for the cache', () => {
    expect(roundPoint(10.01749, 76.34404)).toEqual({ lat: 10.02, lng: 76.34 });
  });
});

describe('isOpenAt (U-07 open now, India time)', () => {
  // 2026-11-18 is a Wednesday. 04:30 UTC = 10:00 IST.
  const wedAt = (utc: string) => new Date(`2026-11-18T${utc}Z`);

  it('uses India time, opening hours and the weekly holiday', () => {
    expect(isOpenAt(DEFAULT_SHOP_TIMINGS, wedAt('04:30:00'))).toBe(true); // 10:00 IST
    expect(isOpenAt(DEFAULT_SHOP_TIMINGS, wedAt('03:00:00'))).toBe(false); // 08:30 IST
    expect(isOpenAt(DEFAULT_SHOP_TIMINGS, wedAt('15:30:00'))).toBe(false); // 21:00 IST, closing time
    const wedHoliday: ShopTimings = { ...DEFAULT_SHOP_TIMINGS, holidays: ['wed'] };
    expect(isOpenAt(wedHoliday, wedAt('04:30:00'))).toBe(false);
  });

  it('handles split hours and a day that crosses midnight UTC', () => {
    const split: ShopTimings = {
      ...DEFAULT_SHOP_TIMINGS,
      thu: [
        { open: '00:00', close: '02:00' },
        { open: '16:00', close: '24:00' },
      ],
    };
    // 19:00 UTC Wednesday = 00:30 IST Thursday.
    expect(isOpenAt(split, wedAt('19:00:00'))).toBe(true);
    expect(isOpenAt(null, wedAt('04:30:00'))).toBe(false);
  });
});

describe('events feed order (U-30)', () => {
  const now = new Date('2026-11-27T12:00:00Z');
  const settings = { distanceKm: 5, freshnessDays: 7, premiumBoost: 1.5 };
  const event = (id: string, like_count: number, km: number, ageDays: number) =>
    ({
      id,
      like_count,
      distance_m: km * 1000,
      live_at: new Date(now.getTime() - ageDays * 86_400_000),
    }) as unknown as EventRow;

  it('ranks by the same score as offers, never with a Premium boost', () => {
    const rows = [event('near', 2, 0.5, 0), event('liked', 10, 2, 0)];
    expect(rankEvents(rows, 'popular', settings, now).map((r) => r.id)).toEqual(['liked', 'near']);
    expect(rankEvents(rows, 'distance', settings, now).map((r) => r.id)).toEqual(['near', 'liked']);
    const older = [event('old', 0, 1, 5), event('new', 0, 9, 0)];
    expect(rankEvents(older, 'newest', settings, now).map((r) => r.id)).toEqual(['new', 'old']);
  });

  it('shows only the poster first name', () => {
    expect(firstName('Anu Mathew')).toBe('Anu');
    expect(firstName(null)).toBe('Adsapp user');
    expect(firstName('  ')).toBe('Adsapp user');
  });
});
