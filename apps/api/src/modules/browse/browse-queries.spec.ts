import { feedQuery, shopsQuery } from './browse-queries';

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
