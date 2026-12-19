import {
  browseQuerySchema,
  eventFeedQuerySchema,
  feedQuerySchema,
  videoFeedQuerySchema,
} from '@adsapp/shared';
import { feedQuery, MAX_CANDIDATES, shopsQuery } from './browse-queries';

const p = { lat: 9.97, lng: 76.28 };

describe('browse SQL: open now (PA-24)', () => {
  it('filters open shops in SQL, before the candidate cut', () => {
    const open = shopsQuery(p, 5000, { openNow: true }, 'distance').sql;
    expect(open).toContain('shop_open_at(s.timings, now())');
    // The filter sits inside the inner query, before LIMIT.
    expect(open.indexOf('shop_open_at')).toBeLessThan(open.indexOf('LIMIT'));
    const feed = feedQuery(p, 5000, { openNow: true, type: 'all' }, { sort: 'distance' }).sql;
    expect(feed).toContain('shop_open_at(s.timings, now())');
  });

  it('adds nothing without openNow', () => {
    expect(shopsQuery(p, 5000, {}, 'distance').sql).not.toContain('shop_open_at');
  });
});

describe('browse SQL: shops taking bookings or delivery (U-35, S-06)', () => {
  // The inner query's WHERE, after the flags in its SELECT list.
  const where = (sql: string) => sql.slice(sql.indexOf('FROM shops s'), sql.indexOf('LIMIT'));

  it('filters in SQL before the candidate cut', () => {
    const sql = shopsQuery(p, 5000, { appointments: true, delivery: true }, 'distance').sql;
    expect(where(sql)).toContain('a.enabled');
    expect(where(sql)).toContain('s.appointments_until > now()');
    expect(where(sql)).toContain('jsonb_array_length(d.value) > 0');
    expect(where(sql)).toContain('s.delivery_enabled');
  });

  it('only reports the flags without the filters', () => {
    const sql = shopsQuery(p, 5000, {}, 'distance').sql;
    expect(sql).toContain('AS takes_appointments');
    expect(sql).toContain('AS delivers');
    expect(where(sql)).not.toContain('a.enabled');
    expect(where(sql)).not.toContain('s.delivery_enabled');
  });
});

describe('browse SQL: Premium label (13 Dec 2026)', () => {
  it("reads the label from the shop's package, false without one", () => {
    const sql = feedQuery(p, 5000, { type: 'all' }, { sort: 'distance' }).sql;
    expect(sql).toContain('pk.premium_badge FROM packages pk WHERE pk.id = s.package_id');
    expect(sql).toContain('AS premium_badge');
  });
});

describe('browse SQL: offer type filter (14 Dec 2026)', () => {
  it('keeps only posts with that discount, inside the candidate query', () => {
    const q = feedQuery(
      p,
      5000,
      { type: 'all', discountType: 'buy_x_get_y' },
      { sort: 'distance' },
    );
    expect(q.sql).toContain('o.discount_type::text = ?');
    expect(q.values).toContain('buy_x_get_y');
    // Before the candidate cut, not on the final rows.
    expect(q.sql.indexOf('o.discount_type::text =')).toBeLessThan(q.sql.indexOf('LIMIT'));
  });

  it('adds nothing without it', () => {
    const sql = feedQuery(p, 5000, { type: 'all' }, { sort: 'distance' }).sql;
    expect(sql).not.toContain('o.discount_type::text =');
  });
});

describe('browse SQL: text search (audit H5)', () => {
  const count = (s: string, part: string) => s.split(part).length - 1;

  it('3+ letters: each match branch keeps to live shops in the circle, so the planner can pick circle or word first', () => {
    const feed = feedQuery(p, 5000, { q: 'tea', type: 'all' }, { sort: 'distance' }).sql;
    // The outer circle + one per branch (title, shop name, item name).
    expect(count(feed, 'ST_DWithin(')).toBe(4);
    expect(count(feed, 'UNION')).toBe(2);
    const shops = shopsQuery(p, 5000, { q: 'tea' }, 'distance').sql;
    expect(count(shops, 'ST_DWithin(')).toBe(4);
    expect(shops).toContain('s.id IN (');
  });

  it('2 letters ("AC", "TV") search shop names in the circle only', () => {
    for (const sql of [
      feedQuery(p, 5000, { q: 'ac', type: 'all' }, { sort: 'distance' }).sql,
      shopsQuery(p, 5000, { q: 'ac' }, 'distance').sql,
    ]) {
      expect(sql).toContain('s.name ILIKE');
      expect(sql).not.toContain('UNION');
      expect(sql).not.toContain('items i');
    }
  });
});

describe('browse lists end at page 10 (audit H4)', () => {
  it('keeps 200 candidates, exactly 10 pages of 20', () => {
    expect(MAX_CANDIDATES).toBe(200);
  });

  it('refuses page 11 of the feed, shops, events and videos', () => {
    const at = { lat: 9.97, lng: 76.28 };
    for (const schema of [
      browseQuerySchema,
      feedQuerySchema,
      eventFeedQuerySchema,
      videoFeedQuerySchema,
    ]) {
      expect(schema.safeParse({ ...at, page: '10' }).success).toBe(true);
      expect(schema.safeParse({ ...at, page: '11' }).success).toBe(false);
    }
  });
});
