import type { MyVideo, VideoCard, VideoStatus } from '@adsapp/shared';
import { Prisma } from '../../generated/prisma/client';
import { type CandidateOrder, candidateIds, point, type Point } from '../browse/browse-queries';

/** One video with everything its card needs. */
export interface VideoRow {
  id: string;
  external_id: string;
  title: string;
  thumbnail_url: string | null;
  channel_name: string;
  caption: string | null;
  place_name: string;
  lat: number;
  lng: number;
  distance_m: number;
  created_at: Date;
  by_shop: boolean;
  paid_partnership: boolean;
  status: VideoStatus;
  status_reason: string | null;
  hidden_by_owner: boolean;
  user_id: string;
  /** The approved creator, only while their approval is active. */
  creator_id: string | null;
  creator_name: string | null;
  creator_handle: string | null;
  creator_points: number | null;
  /** The tagged shop, only while it is live. */
  shop_id: string | null;
  shop_slug: string | null;
  shop_name: string | null;
}

/**
 * Shown to everyone: live, not hidden by its shop, posted by an active account;
 * a creator's reel only while the creator is active (revoked creators' reels
 * leave the feed, CR-16); a shop video only while its shop is live.
 */
export const PUBLIC_VIDEO = Prisma.sql`v.status = 'live' AND NOT v.hidden_by_owner
  AND v.location IS NOT NULL AND u.status = 'active'
  AND (v.creator_id IS NULL OR cp.user_id IS NOT NULL)
  AND (NOT v.by_shop OR s.id IS NOT NULL)`;

function columns(p: Point | null): Prisma.Sql {
  return Prisma.sql`
    v.id, v.external_id, v.title, v.thumbnail_url, v.channel_name, v.caption, v.place_name,
    ST_Y(v.location::geometry) AS lat, ST_X(v.location::geometry) AS lng,
    ${p ? Prisma.sql`ST_Distance(v.location, ${point(p)})` : Prisma.sql`0`} AS distance_m,
    v.created_at, v.by_shop, v.paid_partnership, v.status, v.status_reason, v.hidden_by_owner,
    v.user_id,
    cp.user_id AS creator_id, cu.name AS creator_name, cp.channel_handle AS creator_handle,
    cp.points AS creator_points,
    s.id AS shop_id, s.slug AS shop_slug, s.name AS shop_name`;
}

/** Everything joined to a video `v` (poster, active creator, live shop). */
const JOINS = Prisma.sql`
  JOIN users u ON u.id = v.user_id
  LEFT JOIN creator_profiles cp ON cp.user_id = v.creator_id AND cp.status = 'active'
  LEFT JOIN users cu ON cu.id = cp.user_id
  LEFT JOIN shops s ON s.id = v.shop_id AND s.status = 'live'`;

const FROM = Prisma.sql`FROM creator_videos v ${JOINS}`;

/**
 * Public videos in the circle (U-24): the first MAX_CANDIDATES in the feed's
 * order (popular scores creator points, no boost); exact ranking and the
 * per-creator cap happen in the service.
 */
export function videoFeedQuery(p: Point, radiusM: number, order: CandidateOrder): Prisma.Sql {
  const ranked = candidateIds(
    Prisma.sql`v.id`,
    Prisma.sql`${FROM} WHERE ${PUBLIC_VIDEO} AND ST_DWithin(v.location, ${point(p)}, ${radiusM})`,
    order,
    {
      distance: Prisma.sql`ST_Distance(v.location, ${point(p)})`,
      likes: Prisma.sql`cp.points`,
      liveAt: Prisma.sql`v.created_at`,
      newest: Prisma.sql`v.created_at`,
    },
  );
  return Prisma.sql`
    WITH ranked AS (${ranked})
    SELECT ${columns(p)} FROM ranked r JOIN creator_videos v ON v.id = r.id ${JOINS}`;
}

/** Any videos by id or by a filter (no distance). */
export function videosWhere(where: Prisma.Sql, order = Prisma.sql`v.created_at DESC`, limit = 200) {
  return Prisma.sql`SELECT ${columns(null)} ${FROM} WHERE ${where} ORDER BY ${order} LIMIT ${limit}`;
}

export function toVideoCard(r: VideoRow): VideoCard {
  return {
    id: r.id,
    youtubeId: r.external_id,
    title: r.title,
    thumbnailUrl: r.thumbnail_url,
    channelName: r.channel_name,
    caption: r.caption,
    placeName: r.place_name,
    location: { lat: Number(r.lat), lng: Number(r.lng) },
    distanceM: Math.round(Number(r.distance_m)),
    postedAt: r.created_at.toISOString(),
    byShop: r.by_shop,
    creator:
      r.creator_id && r.creator_handle
        ? {
            id: r.creator_id,
            name: r.creator_name ?? r.channel_name,
            channelHandle: r.creator_handle,
          }
        : null,
    shop:
      r.shop_id && r.shop_slug && r.shop_name
        ? { id: r.shop_id, slug: r.shop_slug, name: r.shop_name }
        : null,
    paidPartnership: r.paid_partnership,
  };
}

export function toMyVideo(r: VideoRow): MyVideo {
  return {
    ...toVideoCard(r),
    status: r.status,
    statusReason: r.status_reason,
    hiddenByOwner: r.hidden_by_owner,
  };
}

/** Sets the video's point (geography columns are written with raw SQL). */
export async function setVideoLocation(
  db: Pick<Prisma.TransactionClient, '$executeRaw'>,
  id: string,
  p: { lat: number; lng: number },
): Promise<void> {
  await db.$executeRaw`
    UPDATE creator_videos
    SET location = ST_SetSRID(ST_MakePoint(${p.lng}, ${p.lat}), 4326)::geography
    WHERE id = ${id}::uuid`;
}

/** The shop's pin, for shop videos (S-20). */
export async function shopPin(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  shopId: string,
): Promise<{ lat: number; lng: number } | null> {
  const rows = await db.$queryRaw<{ lat: number; lng: number }[]>`
    SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
    FROM shops WHERE id = ${shopId}::uuid AND location IS NOT NULL`;
  return rows[0] ?? null;
}
