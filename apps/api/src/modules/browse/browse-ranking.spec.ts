import { DEFAULT_SHOP_TIMINGS, isOpenAt, type ShopTimings } from '@adsapp/shared';
import { paginate, rank, roundPoint } from './browse-ranking';

describe('browse ranking (rule 1, PRD §4 priority ranking)', () => {
  const row = (id: string, distance_m: number, plan_code = 'basic', at = 0) => ({
    id,
    distance_m,
    plan_code,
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
