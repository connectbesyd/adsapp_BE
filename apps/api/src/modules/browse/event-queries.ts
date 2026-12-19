import type { EventCategory } from '@adsapp/shared';
import { Prisma } from '../../generated/prisma/client';
import { type CandidateOrder, candidateIds, escapeLike, point, type Point } from './browse-queries';

/** One live event in the circle (U-30), before ranking. */
export interface EventRow {
  id: string;
  title: string;
  description: string;
  starts_at: Date;
  ends_at: Date;
  place_name: string;
  category: EventCategory;
  images: string[] | null;
  like_count: number;
  going_count: number;
  /** When its payment was verified (U-34 freshness). */
  live_at: Date;
  lat: number;
  lng: number;
  distance_m: number;
  poster_name: string | null;
  /** The tagged shop, only while it is live. */
  shop_id: string | null;
  shop_slug: string | null;
  shop_name: string | null;
  shop_logo: string | null;
}

/**
 * Live events that haven't ended, of active accounts, in the circle (rule 1).
 * Search matches the title and the place name. Ranking happens in the service.
 */
export function eventsQuery(
  p: Point,
  radiusM: number,
  order: CandidateOrder,
  q?: string,
): Prisma.Sql {
  const pattern = q ? `%${escapeLike(q)}%` : null;
  // Events never get the priority boost.
  const ranked = candidateIds(
    Prisma.sql`e.id`,
    Prisma.sql`
      FROM local_events e
      JOIN users u ON u.id = e.user_id
      WHERE ${LIVE_EVENT}
        AND ST_DWithin(e.location, ${point(p)}, ${radiusM})
        ${pattern ? Prisma.sql`AND (e.title ILIKE ${pattern} OR e.place_name ILIKE ${pattern})` : Prisma.empty}`,
    order,
    {
      distance: Prisma.sql`ST_Distance(e.location, ${point(p)})`,
      likes: Prisma.sql`e.like_count`,
      liveAt: Prisma.sql`COALESCE(e.went_live_at, e.created_at)`,
      newest: Prisma.sql`COALESCE(e.went_live_at, e.created_at)`,
    },
  );
  return Prisma.sql`
    WITH ranked AS (${ranked})
    SELECT ${eventColumns(p)}
    FROM ranked r
    JOIN local_events e ON e.id = r.id
    JOIN users u ON u.id = e.user_id
    LEFT JOIN shops s ON s.id = e.shop_id AND s.status = 'live'`;
}

/** One live event for its shared page (U-19); distance 0 (no location sent). */
export function eventPageQuery(id: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${eventColumns(null)}
    FROM local_events e
    JOIN users u ON u.id = e.user_id
    LEFT JOIN shops s ON s.id = e.shop_id AND s.status = 'live'
    WHERE e.id = ${id}::uuid AND ${LIVE_EVENT}`;
}

const LIVE_EVENT = Prisma.sql`e.status = 'live' AND e.ends_at > now() AND e.location IS NOT NULL
  AND u.status = 'active'`;

function eventColumns(p: Point | null): Prisma.Sql {
  return Prisma.sql`
    e.id, e.title, e.description, e.starts_at, e.ends_at, e.place_name, e.category, e.images,
    e.like_count, e.going_count,
    COALESCE(e.went_live_at, e.created_at) AS live_at,
    ST_Y(e.location::geometry) AS lat, ST_X(e.location::geometry) AS lng,
    ${p ? Prisma.sql`ST_Distance(e.location, ${point(p)})` : Prisma.sql`0`} AS distance_m,
    u.name AS poster_name,
    s.id AS shop_id, s.slug AS shop_slug, s.name AS shop_name, s.logo AS shop_logo`;
}
