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
    const q = feedQuery(p, 5000, { type: 'all', discountType: 'buy_x_get_y' }, { sort: 'distance' });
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
