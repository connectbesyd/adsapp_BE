import {
  BROWSE_MAX_PAGES,
  BROWSE_PAGE_SIZE,
  type CouponDesign,
  type DiscountType,
} from '@adsapp/shared';
import { Prisma } from '../../generated/prisma/client';
import type { FeedRankSettings } from './browse-ranking';

/**
 * Radius queries (rule 1): ST_DWithin + ST_Distance on the GiST-indexed
 * geography columns. Only parameterised Prisma.sql fragments, never strings.
 * At most MAX_CANDIDATES rows come back, picked by the list's own order over
 * the whole circle (`candidateIds`); filtering on opening hours, the exact
 * ranking and paging happen in the services.
 */
/** 200: every page a list can have (BROWSE_MAX_PAGES), cut from 1,000 (audit H4). */
export const MAX_CANDIDATES = BROWSE_PAGE_SIZE * BROWSE_MAX_PAGES;

/** The order a list is shown in; `popular` carries the admin's score settings (A-09). */
export type CandidateOrder =
  { sort: 'distance' | 'newest' } | { sort: 'popular'; settings: FeedRankSettings };

/** SQL expressions over the ranking query's own tables that the candidate order reads. */
export interface RankColumns {
  /** Distance in metres from the search point. */
  distance: Prisma.Sql;
  /** Likes (or creator points) for the popular score. */
  likes: Prisma.Sql;
  /** When the post went live, for the score's freshness. */
  liveAt: Prisma.Sql;
  /** The date `newest` sorts by. */
  newest: Prisma.Sql;
  /** Gets the priority boost; omitted = never boosted. */
  boosted?: Prisma.Sql;
}

/**
 * The ids of the MAX_CANDIDATES rows of `from` (a FROM … WHERE … clause) that
 * come first in the list's order: the highest popular score (feedScore,
 * computed the same way in SQL), the newest or the nearest. Picking the
 * nearest rows for every order would leave out popular or new posts a few km
 * away wherever a circle holds more than MAX_CANDIDATES posts, as in any city.
 * Only the few columns the order needs are worked out for every row in the
 * circle; the caller then loads the full rows for these ids only. The service
 * ranks them again with the exact rules, so ties and rounding here don't matter.
 */
export function candidateIds(
  id: Prisma.Sql,
  from: Prisma.Sql,
  order: CandidateOrder,
  cols: RankColumns,
): Prisma.Sql {
  const by =
    order.sort === 'popular'
      ? Prisma.sql`${popularScore(cols, order.settings)} DESC, ${cols.distance}, ${cols.liveAt} DESC`
      : order.sort === 'newest'
        ? Prisma.sql`${cols.newest} DESC NULLS LAST, ${cols.distance}`
        : Prisma.sql`${cols.distance}, ${cols.newest} DESC NULLS LAST`;
  return Prisma.sql`SELECT ${id} AS id ${from} ORDER BY ${by} LIMIT ${MAX_CANDIDATES}`;
}

/** feedScore (browse-ranking.ts) in SQL: (likes + 1) × 1/(1 + km/D) × 1/(1 + days/H) × boost. */
export function popularScore(cols: RankColumns, s: FeedRankSettings): Prisma.Sql {
  const boost = cols.boosted
    ? Prisma.sql`CASE WHEN ${cols.boosted} THEN ${s.premiumBoost}::float8 ELSE 1 END`
    : Prisma.sql`1`;
  return Prisma.sql`((GREATEST(COALESCE(${cols.likes}, 0), 0) + 1)::float8
    / (1 + GREATEST(${cols.distance}, 0) / 1000.0 / ${s.distanceKm}::float8)
    / (1 + GREATEST(EXTRACT(EPOCH FROM (now() - ${cols.liveAt})), 0) / 86400.0 / ${s.freshnessDays}::float8)
    * ${boost})`;
}

export interface Point {
  lat: number;
  lng: number;
}

export interface Filters {
  category?: string;
  q?: string;
  /** Only shops open now (U-07), filtered here before the candidate cut (audit PA-24). */
  openNow?: boolean;
  /** Only shops taking token bookings now (`TAKES_APPOINTMENTS`). */
  appointments?: boolean;
  /** Only shops taking delivery orders now (`DELIVERS`). */
  delivery?: boolean;
}

export interface ShopColumns {
  shop_id: string;
  slug: string;
  name: string;
  logo: string | null;
  address_line: string | null;
  timings: unknown;
  plan_code: string;
  /** The shop's package has priority ranking (A-09). */
  priority: boolean;
  /** The shop's package shows the Premium label (A-09). */
  premium_badge: boolean;
  category_slug: string | null;
  category_name: string | null;
  lat: number;
  lng: number;
  distance_m: number;
}

export interface OfferRow extends ShopColumns {
  offer_id: string;
  kind: 'offer' | 'coupon';
  coupon_design: CouponDesign;
  title: string;
  images: string[] | null;
  like_count: number;
  /** When it went live: the later of its first publish and its valid-from (U-34 freshness). */
  live_at: Date;
  discount_type: 'percent' | 'flat' | 'buy_x_get_y' | 'free_item';
  discount_value: number | null;
  buy_qty: number | null;
  get_qty: number | null;
  valid_to: Date;
  published_at: Date | null;
  coupon_id: string | null;
  coupon_remaining: number | null;
  coupon_expires_at: Date | null;
}

export interface ShopRow extends ShopColumns {
  signboard_photo: string | null;
  follower_count: number;
  went_live_at: Date | null;
  live_offers: number;
  live_coupons: number;
  takes_appointments: boolean;
  delivers: boolean;
}

export const point = (p: Point) =>
  Prisma.sql`ST_SetSRID(ST_MakePoint(${p.lng}, ${p.lat}), 4326)::geography`;

/** A coupon anyone can still claim. */
const LIVE_COUPON = Prisma.sql`c.is_active AND c.expires_at > now() AND c.claimed_count < c.total_limit`;

/** The shop's package has priority ranking (A-09); no package = Free = none. */
const PRIORITY = Prisma.sql`COALESCE((SELECT pk.priority_ranking FROM packages pk WHERE pk.id = s.package_id), false)`;

/** The shop's package shows the Premium label on its offer posts (A-09). */
const PREMIUM_BADGE = Prisma.sql`COALESCE((SELECT pk.premium_badge FROM packages pk WHERE pk.id = s.package_id), false)`;

/** An offer that is published and inside its validity window (S-08 auto-expiry). */
const LIVE_OFFER = Prisma.sql`o.status = 'active' AND o.valid_from <= now() AND o.valid_to > now()`;

/**
 * A post of table alias `a` worth showing: an offer post always; a
 * coupon-only post only while its coupon can be claimed (it has nothing else
 * to show). `LIVE_OFFER`-style checks still apply on top.
 */
export function postShown(a: string): Prisma.Sql {
  const t = Prisma.raw(a);
  return Prisma.sql`(${t}.kind = 'offer' OR EXISTS (SELECT 1 FROM coupons pc WHERE pc.offer_id = ${t}.id
    AND pc.is_active AND pc.expires_at > now() AND pc.claimed_count < pc.total_limit))`;
}

/**
 * Live shops in the circle, plus category, open-now and search filters.
 * Open now uses `shop_open_at` (migration 20261210120000, the same rule as
 * `isOpenAt`), so in a dense area at night the 1,000 candidates are open
 * shops, not the nearest shops of which most are closed. Search matches
 * the shop name, and either (feed) this offer's title or linked items, or
 * (shops list) any live offer or visible item of the shop (U-07). Item names
 * count only for shops that take orders, since only their items are public.
 */
/**
 * The shop takes token bookings: the same rule as `appointmentsAccess` (shop
 * live is checked by the caller): Appointments paid, bookings switched on and
 * a bookable queue (on, within the package limit, not deleted) with at least
 * one session in its weekly schedule.
 */
const TAKES_APPOINTMENTS = Prisma.sql`(s.appointments_until > now()
  AND EXISTS (SELECT 1 FROM appointment_settings a WHERE a.shop_id = s.id AND a.enabled)
  AND EXISTS (
    SELECT 1 FROM appointment_queues q
    WHERE q.shop_id = s.id AND q.active AND q.disabled_at IS NULL AND q.archived_at IS NULL
      AND jsonb_typeof(q.schedule) = 'object'
      AND EXISTS (SELECT 1 FROM jsonb_each(q.schedule) d
                  WHERE jsonb_typeof(d.value) = 'array' AND jsonb_array_length(d.value) > 0)))`;

/** The shop takes delivery orders: `shopTakesOrders` (Delivery paid and switched on). */
const DELIVERS = Prisma.sql`(s.delivery_addon_until > now() AND s.delivery_enabled)`;

/** Shorter searches make no pg_trgm trigram: they match shop names only. */
export const SEARCH_TRIGRAM_MIN = 3;

function shopFilters(p: Point, radiusM: number, f: Filters, scope: 'offer' | 'shop'): Prisma.Sql {
  const pattern = f.q ? `%${escapeLike(f.q)}%` : null;
  // Every branch of a search keeps to live shops in the circle, so the planner
  // can start from whichever is smaller: the circle (GiST) for a common word,
  // or the word (pg_trgm GIN on shop names, offer titles, item names) for a
  // rare one. An OR of per-row subqueries could use neither index (audit H5).
  const nearShop = (a: string) => {
    const t = Prisma.raw(a);
    return Prisma.sql`${t}.status = 'live' AND ${t}.location IS NOT NULL
      AND ST_DWithin(${t}.location, ${point(p)}, ${radiusM})`;
  };
  const search = !pattern
    ? Prisma.empty
    : // Two letters ("AC", "TV") make no trigram, so no index helps: shop names
      // in the circle only, which stays cheap.
      f.q!.length < SEARCH_TRIGRAM_MIN
      ? Prisma.sql`AND s.name ILIKE ${pattern}`
      : scope === 'offer'
        ? Prisma.sql`AND o.id IN (
          SELECT o2.id FROM offers o2 JOIN shops s2 ON s2.id = o2.shop_id
            WHERE o2.title ILIKE ${pattern} AND o2.status = 'active' AND ${nearShop('s2')}
          UNION
          SELECT o2.id FROM shops s2 JOIN offers o2 ON o2.shop_id = s2.id
            WHERE s2.name ILIKE ${pattern} AND o2.status = 'active' AND o2.valid_to > now()
              AND ${nearShop('s2')}
          UNION
          SELECT oi.offer_id FROM items i
            JOIN shops s3 ON s3.id = i.shop_id
            JOIN offer_items oi ON oi.item_id = i.id
            WHERE i.name ILIKE ${pattern} AND NOT i.is_hidden
              AND s3.delivery_enabled AND s3.delivery_addon_until > now() AND ${nearShop('s3')})`
        : Prisma.sql`AND s.id IN (
          SELECT s2.id FROM shops s2 WHERE s2.name ILIKE ${pattern} AND ${nearShop('s2')}
          UNION
          SELECT so.shop_id FROM offers so JOIN shops s2 ON s2.id = so.shop_id
            WHERE so.title ILIKE ${pattern} AND so.status = 'active'
              AND so.valid_from <= now() AND so.valid_to > now() AND ${postShown('so')}
              AND ${nearShop('s2')}
          UNION
          SELECT i.shop_id FROM items i JOIN shops s3 ON s3.id = i.shop_id
            WHERE i.name ILIKE ${pattern} AND NOT i.is_hidden
              AND s3.delivery_enabled AND s3.delivery_addon_until > now() AND ${nearShop('s3')})`;
  return Prisma.sql`
    s.status = 'live' AND s.location IS NOT NULL
    AND ST_DWithin(s.location, ${point(p)}, ${radiusM})
    ${f.category ? Prisma.sql`AND cat.slug = ${f.category}` : Prisma.empty}
    ${f.openNow ? Prisma.sql`AND shop_open_at(s.timings, now())` : Prisma.empty}
    ${f.appointments ? Prisma.sql`AND ${TAKES_APPOINTMENTS}` : Prisma.empty}
    ${f.delivery ? Prisma.sql`AND ${DELIVERS}` : Prisma.empty}
    ${search}`;
}

const shopColumns = (p: Point) => Prisma.sql`
  s.id AS shop_id, s.slug, s.name, s.logo, s.address_line, s.timings, s.plan_code::text AS plan_code,
  ${PRIORITY} AS priority, ${PREMIUM_BADGE} AS premium_badge,
  cat.slug AS category_slug, cat.name AS category_name,
  ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng,
  ST_Distance(s.location, ${point(p)}) AS distance_m`;

/**
 * Live offers of live shops in the circle (U-05). Coupon-only posts show only
 * while their coupon can be claimed, so they are never in `type=offers`.
 */
export function feedQuery(
  p: Point,
  radiusM: number,
  f: Filters & { type: 'all' | 'offers' | 'coupons'; discountType?: DiscountType },
  order: CandidateOrder,
): Prisma.Sql {
  const discountFilter = f.discountType
    ? Prisma.sql`AND o.discount_type::text = ${f.discountType}`
    : Prisma.empty;
  const typeFilter =
    f.type === 'coupons'
      ? Prisma.sql`AND c.id IS NOT NULL AND ${LIVE_COUPON}`
      : f.type === 'offers'
        ? Prisma.sql`AND NOT (c.id IS NOT NULL AND ${LIVE_COUPON})`
        : Prisma.empty;
  const ranked = candidateIds(
    Prisma.sql`o.id`,
    Prisma.sql`
      FROM offers o
      JOIN shops s ON s.id = o.shop_id
      LEFT JOIN categories cat ON cat.id = s.category_id
      LEFT JOIN coupons c ON c.offer_id = o.id
      LEFT JOIN packages pk ON pk.id = s.package_id
      WHERE ${LIVE_OFFER} AND (o.kind = 'offer' OR (c.id IS NOT NULL AND ${LIVE_COUPON}))
        AND ${shopFilters(p, radiusM, f, 'offer')} ${typeFilter} ${discountFilter}`,
    order,
    {
      distance: Prisma.sql`ST_Distance(s.location, ${point(p)})`,
      likes: Prisma.sql`o.like_count`,
      liveAt: Prisma.sql`GREATEST(o.valid_from, COALESCE(o.published_at, o.valid_from))`,
      newest: Prisma.sql`o.published_at`,
      boosted: Prisma.sql`COALESCE(pk.priority_ranking, false)`,
    },
  );
  return Prisma.sql`
    WITH ranked AS (${ranked})
    SELECT ${shopColumns(p)},
      o.id AS offer_id, o.kind::text AS kind, o.coupon_design::text AS coupon_design, o.title, o.images, o.like_count, o.discount_type::text AS discount_type,
      o.discount_value, o.buy_qty, o.get_qty, o.valid_to, o.published_at,
      GREATEST(o.valid_from, COALESCE(o.published_at, o.valid_from)) AS live_at,
      CASE WHEN c.id IS NOT NULL AND ${LIVE_COUPON} THEN c.id END AS coupon_id,
      CASE WHEN c.id IS NOT NULL AND ${LIVE_COUPON} THEN c.total_limit - c.claimed_count END AS coupon_remaining,
      CASE WHEN c.id IS NOT NULL AND ${LIVE_COUPON} THEN c.expires_at END AS coupon_expires_at
    FROM ranked r
    JOIN offers o ON o.id = r.id
    JOIN shops s ON s.id = o.shop_id
    LEFT JOIN categories cat ON cat.id = s.category_id
    LEFT JOIN coupons c ON c.offer_id = o.id`;
}

/**
 * Live shops in the circle with their live offer and coupon counts (U-06).
 * Live offers = offer posts; live coupons = claimable coupons of any post.
 */
export function shopsQuery(
  p: Point,
  radiusM: number,
  f: Filters,
  sort: 'distance' | 'newest',
): Prisma.Sql {
  const by =
    sort === 'newest'
      ? Prisma.sql`s.went_live_at DESC NULLS LAST, distance_m`
      : Prisma.sql`distance_m`;
  // The counts are worked out only for the shops that make the list.
  return Prisma.sql`
    SELECT t.*,
      (SELECT count(*)::int FROM offers o WHERE o.shop_id = t.shop_id AND o.kind = 'offer' AND ${LIVE_OFFER}) AS live_offers,
      (SELECT count(*)::int FROM offers o JOIN coupons c ON c.offer_id = o.id
        WHERE o.shop_id = t.shop_id AND ${LIVE_OFFER} AND ${LIVE_COUPON}) AS live_coupons
    FROM (
      SELECT ${shopColumns(p)}, s.signboard_photo, s.follower_count, s.went_live_at,
        ${TAKES_APPOINTMENTS} AS takes_appointments, ${DELIVERS} AS delivers
      FROM shops s
      LEFT JOIN categories cat ON cat.id = s.category_id
      WHERE ${shopFilters(p, radiusM, f, 'shop')}
      ORDER BY ${by}
      LIMIT ${MAX_CANDIDATES}
    ) t`;
}

export interface BannerRow {
  id: string;
  image: string;
  offer_id: string | null;
  shop_slug: string;
  distance_m: number;
  priority: boolean;
  /** The linked offer's likes and go-live time; 0 and now for a banner that opens the shop. */
  like_count: number;
  live_at: Date;
}

/** Banners a user can see at most; the rest wait for a later visit. */
export const MAX_BANNERS_SHOWN = 10;

/**
 * Approved banners inside their dates whose circle — the shop's pin with the
 * `bannerReachKm` setting as radius (`reachM`) — overlaps the user's circle
 * (U-04). Only while the shop is live and on a Premium package that
 * allows banners (a lapsed or downgraded shop's banners hide, and come back
 * on Premium again), and, for a banner that opens an offer, while that offer
 * is live. Up to 50 candidates; BrowseService puts banners of shops with
 * priority ranking first, then orders by the linked offer's score, and keeps
 * MAX_BANNERS_SHOWN.
 */
export function bannersQuery(p: Point, radiusM: number, reachM: number): Prisma.Sql {
  return Prisma.sql`
    SELECT b.id, b.image, b.offer_id, s.slug AS shop_slug,
      COALESCE(ST_Distance(s.location, ${point(p)}), 0) AS distance_m,
      ${PRIORITY} AS priority,
      COALESCE(o.like_count, 0) AS like_count,
      COALESCE(GREATEST(o.valid_from, COALESCE(o.published_at, o.valid_from)), now()) AS live_at
    FROM banners b
    JOIN shops s ON s.id = b.shop_id
    JOIN packages pk ON pk.id = s.package_id
    LEFT JOIN offers o ON o.id = b.offer_id
    WHERE b.status = 'active' AND b.starts_at <= now() AND b.ends_at > now()
      AND s.status = 'live' AND s.plan_code = 'premium' AND pk.max_banners > 0
      AND (b.offer_id IS NULL OR (${LIVE_OFFER} AND ${postShown('o')}))
      AND s.location IS NOT NULL
      AND ST_DWithin(s.location, ${point(p)}, ${reachM + radiusM})
    ORDER BY b.sort_order, b.created_at
    LIMIT 50`;
}

/** % and _ typed by a user are literal characters, not wildcards. */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}
