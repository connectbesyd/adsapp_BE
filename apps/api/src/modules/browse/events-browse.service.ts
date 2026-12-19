import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type EventCard,
  type EventFeedPage,
  type EventFeedQuery,
  type EventPage,
  type Media,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { BrowseCache } from './browse-cache';
import { BrowseService } from './browse.service';
import { rankByScore, roundPoint } from './browse-ranking';
import { type EventRow, eventPageQuery, eventsQuery } from './event-queries';

/**
 * The Events feed (U-30) and a shared event (U-19). Same radius rules and
 * 60 s cache as the offers feed (rule 1). Default order is popular — the same
 * score as offers but never with the Premium boost, since every event pays the
 * same price. Guests see everything; `liked` is added after the cache.
 */
@Injectable()
export class EventsBrowseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly browse: BrowseService,
    private readonly cache: BrowseCache,
  ) {}

  async feed(q: EventFeedQuery, userId?: string): Promise<EventFeedPage> {
    const p = roundPoint(q.lat, q.lng);
    const search = q.q?.toLowerCase();
    const page = await this.cache.nearbyPage(
      'events',
      p,
      q.radiusKm,
      { q: search, sort: q.sort },
      q.page,
      async () => {
        const settings = await this.browse.rankSettings();
        const rows = await this.prisma.$queryRaw<EventRow[]>(
          eventsQuery(
            p,
            q.radiusKm * 1000,
            q.sort === 'popular' ? { sort: 'popular', settings } : { sort: q.sort },
            search,
          ),
        );
        const now = new Date();
        return rankEvents(rows, q.sort, settings, now).map((r) => this.card(r));
      },
    );
    const liked = await this.likedEvents(
      userId,
      page.items.map((e) => e.id),
    );
    return {
      ...page,
      items: page.items.map((e) => ({ ...e, liked: liked ? liked.has(e.id) : null })),
    };
  }

  async page(id: string, userId?: string): Promise<EventPage> {
    const [row] = await this.prisma.$queryRaw<EventRow[]>(eventPageQuery(id));
    if (!row) {
      throw new AppError(
        ErrorCode.NOT_FOUND,
        'This event has ended or is not available.',
        HttpStatus.NOT_FOUND,
      );
    }
    const [liked, going] = await Promise.all([
      this.likedEvents(userId, [row.id]),
      userId
        ? this.prisma.eventGoing.findUnique({
            where: { userId_eventId: { userId, eventId: row.id } },
            select: { userId: true },
          })
        : null,
    ]);
    // The page shows no distance: the location of the visitor isn't sent.
    const { distanceM: _distance, ...card } = this.card(row);
    return {
      ...card,
      description: row.description,
      liked: liked ? liked.has(row.id) : null,
      goingCount: Number(row.going_count),
      going: userId ? going !== null : null,
    };
  }

  private async likedEvents(
    userId: string | undefined,
    ids: string[],
  ): Promise<Set<string> | null> {
    if (!userId) return null;
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.eventLike.findMany({
      where: { userId, eventId: { in: ids } },
      select: { eventId: true },
    });
    return new Set(rows.map((r) => r.eventId));
  }

  private card(r: EventRow): EventCard {
    const images = (r.images ?? []).map((k) => this.media(k));
    return {
      id: r.id,
      title: r.title,
      startsAt: r.starts_at.toISOString(),
      endsAt: r.ends_at.toISOString(),
      placeName: r.place_name,
      category: r.category,
      location: { lat: r.lat, lng: r.lng },
      distanceM: Math.round(Number(r.distance_m)),
      poster: images[0] ?? null,
      images,
      likeCount: Number(r.like_count),
      liked: null,
      postedBy: {
        name: firstName(r.poster_name),
        shop:
          r.shop_id && r.shop_slug && r.shop_name
            ? {
                id: r.shop_id,
                slug: r.shop_slug,
                name: r.shop_name,
                logo: r.shop_logo ? this.media(r.shop_logo) : null,
              }
            : null,
      },
    };
  }

  private media(key: string): Media {
    return this.storage.media(key);
  }
}

/** popular: score (no Premium boost); distance: nearest first; newest: latest to go live first. */
export function rankEvents(
  rows: EventRow[],
  sort: EventFeedQuery['sort'],
  settings: Parameters<typeof rankByScore>[2],
  now: Date,
): EventRow[] {
  if (sort === 'popular') {
    return rankByScore(
      rows,
      (r) => ({
        likes: Number(r.like_count),
        distanceM: Number(r.distance_m),
        liveAt: r.live_at,
        boosted: false,
      }),
      settings,
      now,
    );
  }
  const copy = [...rows];
  if (sort === 'newest') return copy.sort((a, b) => b.live_at.getTime() - a.live_at.getTime());
  return copy.sort((a, b) => Number(a.distance_m) - Number(b.distance_m));
}

/** Only the first name is shown publicly (privacy, rule 13). */
export function firstName(name: string | null): string {
  return name?.trim().split(/\s+/)[0] || 'Adsapp user';
}
