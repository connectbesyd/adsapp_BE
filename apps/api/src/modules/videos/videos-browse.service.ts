import { HttpStatus, Injectable } from '@nestjs/common';
import {
  BROWSE_PAGE_SIZE,
  ErrorCode,
  type VideoCard,
  type VideoFeedPage,
  type VideoFeedQuery,
  type VideoList,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { BrowseCache } from '../browse/browse-cache';
import { type FeedRankSettings, rankByScore, roundPoint } from '../browse/browse-ranking';
import {
  PUBLIC_VIDEO,
  toVideoCard,
  type VideoRow,
  videoFeedQuery,
  videosWhere,
} from './video-queries';

type Sort = 'popular' | 'distance' | 'newest';

/**
 * The Videos tab (U-24, CR-11) and video pages. Same radius rules and 60 s
 * cache as the other feeds (rule 1). Default order: Popular once creator codes
 * are on (score = (creator points + 1) × nearness × freshness, no boost, at
 * most `reelsPerCreatorPerPage` reels of one creator in each page of 20),
 * nearest first before that. Nearest and Newest stay available.
 */
@Injectable()
export class VideosBrowseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: BrowseCache,
    private readonly settings: SettingsService,
  ) {}

  async feed(q: VideoFeedQuery, now = new Date()): Promise<VideoFeedPage> {
    const s = await this.settings.get();
    const sort: Sort = q.sort ?? (s.creatorCodesEnabled ? 'popular' : 'distance');
    const p = roundPoint(q.lat, q.lng);
    const cap = s.reelsPerCreatorPerPage;
    const page = await this.cache.nearbyPage(
      'videos',
      p,
      q.radiusKm,
      { sort, cap },
      q.page,
      async () => {
        const rank = {
          distanceKm: s.reelDistanceKm,
          freshnessDays: s.reelFreshnessDays,
          premiumBoost: 1,
        };
        const rows = await this.prisma.$queryRaw<VideoRow[]>(
          videoFeedQuery(
            p,
            q.radiusKm * 1000,
            sort === 'popular' ? { sort, settings: rank } : { sort },
          ),
        );
        return orderVideos(rows, sort, rank, cap, now).map(toVideoCard);
      },
    );
    return { ...page, sort };
  }

  /** One live video, for its shared page. */
  async page(id: string): Promise<VideoCard> {
    const [row] = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(Prisma.sql`v.id = ${id}::uuid AND ${PUBLIC_VIDEO}`),
    );
    if (!row) {
      throw new AppError(ErrorCode.NOT_FOUND, 'This video is not available.', HttpStatus.NOT_FOUND);
    }
    return toVideoCard(row);
  }

  /** Videos tagged to a live shop, for its page (U-24), newest first. */
  async ofShop(slug: string): Promise<VideoList> {
    const rows = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(
        Prisma.sql`s.slug = ${slug} AND ${PUBLIC_VIDEO}`,
        Prisma.sql`v.created_at DESC`,
        50,
      ),
    );
    return { items: rows.map(toVideoCard) };
  }

  /** A creator's live reels, newest first (creator page, CR-04). */
  async ofCreator(creatorId: string): Promise<VideoList> {
    const rows = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(
        Prisma.sql`v.creator_id = ${creatorId}::uuid AND ${PUBLIC_VIDEO}`,
        Prisma.sql`v.created_at DESC`,
        100,
      ),
    );
    return { items: rows.map(toVideoCard) };
  }
}

/** popular: score with creator points; distance: nearest; newest: latest first. */
export function orderVideos(
  rows: VideoRow[],
  sort: Sort,
  rank: FeedRankSettings,
  cap: number,
  now: Date,
): VideoRow[] {
  if (sort === 'newest') {
    return [...rows].sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  }
  if (sort === 'distance') {
    return [...rows].sort(
      (a, b) =>
        Number(a.distance_m) - Number(b.distance_m) ||
        b.created_at.getTime() - a.created_at.getTime(),
    );
  }
  const ranked = rankByScore(
    rows,
    (r) => ({
      likes: Number(r.creator_points ?? 0),
      distanceM: Number(r.distance_m),
      liveAt: r.created_at,
      boosted: false,
    }),
    rank,
    now,
  );
  return capPerCreator(ranked, (r) => r.creator_id, cap, BROWSE_PAGE_SIZE);
}

/**
 * At most `cap` rows of one creator in each page, keeping the order otherwise:
 * a creator's extra rows move to later pages. When only one creator's rows are
 * left, pages are filled anyway, so page boundaries stay at `pageSize`.
 */
export function capPerCreator<T>(
  rows: T[],
  creatorOf: (row: T) => string | null,
  cap: number,
  pageSize: number,
): T[] {
  const out: T[] = [];
  let rest = rows;
  while (rest.length > 0) {
    const page: T[] = [];
    const left: T[] = [];
    const counts = new Map<string, number>();
    for (const row of rest) {
      const creator = creatorOf(row);
      const used = creator ? (counts.get(creator) ?? 0) : 0;
      if (page.length < pageSize && (!creator || used < cap)) {
        page.push(row);
        if (creator) counts.set(creator, used + 1);
      } else {
        left.push(row);
      }
    }
    while (page.length < pageSize && left.length > 0) page.push(left.shift()!);
    out.push(...page);
    rest = left;
  }
  return out;
}
