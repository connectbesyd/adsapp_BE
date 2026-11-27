import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  type BannerList,
  discountLabel,
  type FeedItem,
  type FeedPage,
  type FeedQuery,
  type BrowseQuery,
  isOpenAt,
  type Media,
  type ShopCard,
  type ShopPage,
  type ShopSummary,
  shopTimingsSchema,
} from '@adsapp/shared';
import type Redis from 'ioredis';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { StorageService } from '../../infra/storage/storage.module';
import {
  bannersQuery,
  feedQuery,
  type OfferRow,
  type ShopColumns,
  type ShopRow,
  shopsQuery,
} from './browse-queries';
import { paginate, rank, roundPoint } from './browse-ranking';

/** Rule 1: results are cached by rounded location + radius + filters for 60 s. */
export const BROWSE_CACHE_SECONDS = 60;

/**
 * Guest browsing (U-04 – U-07, U-10): the offers and coupons feed, the shops
 * list / map and the area banners, nearest first, 20 per page. The location
 * is used for this query only and never stored.
 */
@Injectable()
export class BrowseService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly storage: StorageService,
  ) {}

  async feed(q: FeedQuery): Promise<FeedPage> {
    const p = roundPoint(q.lat, q.lng);
    const filters = { category: q.category, q: q.q?.toLowerCase(), type: q.type };
    const all = await this.cached(
      'feed',
      { p, r: q.radiusKm, ...filters, open: q.openNow, sort: q.sort },
      async () => {
        const rows = await this.prisma.$queryRaw<OfferRow[]>(
          feedQuery(p, q.radiusKm * 1000, filters),
        );
        const now = new Date();
        const open = rows.filter((r) => !q.openNow || isOpenAt(timingsOf(r), now));
        return rank(open, q.sort, (r) => r.published_at).map((r) => this.feedItem(r, now));
      },
    );
    return paginate(all, q.page);
  }

  async shops(q: BrowseQuery): Promise<ShopPage> {
    const p = roundPoint(q.lat, q.lng);
    const filters = { category: q.category, q: q.q?.toLowerCase() };
    const all = await this.cached(
      'shops',
      { p, r: q.radiusKm, ...filters, open: q.openNow, sort: q.sort },
      async () => {
        const rows = await this.prisma.$queryRaw<ShopRow[]>(
          shopsQuery(p, q.radiusKm * 1000, filters),
        );
        const now = new Date();
        const open = rows.filter((r) => !q.openNow || isOpenAt(timingsOf(r), now));
        return rank(open, q.sort, (r) => r.went_live_at).map((r) => this.shopCard(r, now));
      },
    );
    return paginate(all, q.page);
  }

  async banners(q: Pick<BrowseQuery, 'lat' | 'lng' | 'radiusKm'>): Promise<BannerList> {
    const p = roundPoint(q.lat, q.lng);
    const banners = await this.cached('banners', { p, r: q.radiusKm }, async () => {
      const rows = await this.prisma.$queryRaw<
        { id: string; image: string; offer_id: string | null; shop_slug: string }[]
      >(bannersQuery(p, q.radiusKm * 1000));
      return rows.map((b) => ({
        id: b.id,
        image: this.media(b.image)!,
        shopSlug: b.shop_slug,
        offerId: b.offer_id,
      }));
    });
    return { banners };
  }

  /** Whole filtered + ranked list from Valkey, or computed and stored for 60 s. */
  private async cached<T>(kind: string, params: object, load: () => Promise<T>): Promise<T> {
    const key = `browse:${kind}:${createHash('sha1').update(JSON.stringify(params)).digest('hex')}`;
    const hit = await this.redis.get(key);
    if (hit) return JSON.parse(hit) as T;
    const value = await load();
    await this.redis.set(key, JSON.stringify(value), 'EX', BROWSE_CACHE_SECONDS);
    return value;
  }

  private feedItem(r: OfferRow, now: Date): FeedItem {
    return {
      offer: {
        id: r.offer_id,
        title: r.title,
        poster: this.media(r.poster),
        discountType: r.discount_type,
        discountLabel: discountLabel({
          discountType: r.discount_type,
          discountValue: r.discount_value,
          buyQty: r.buy_qty,
          getQty: r.get_qty,
        }),
        validTo: r.valid_to.toISOString(),
        publishedAt: r.published_at?.toISOString() ?? null,
      },
      coupon:
        r.coupon_id && r.coupon_expires_at
          ? {
              id: r.coupon_id,
              remaining: r.coupon_remaining ?? 0,
              expiresAt: r.coupon_expires_at.toISOString(),
            }
          : null,
      shop: this.shopSummary(r, now),
    };
  }

  private shopCard(r: ShopRow, now: Date): ShopCard {
    return {
      ...this.shopSummary(r, now),
      signboardPhoto: this.media(r.signboard_photo),
      liveOffers: r.live_offers,
      liveCoupons: r.live_coupons,
      followerCount: r.follower_count,
    };
  }

  private shopSummary(r: ShopColumns, now: Date): ShopSummary {
    return {
      id: r.shop_id,
      slug: r.slug,
      name: r.name,
      logo: this.media(r.logo),
      category: r.category_slug ? { slug: r.category_slug, name: r.category_name ?? '' } : null,
      addressLine: r.address_line,
      location: { lat: r.lat, lng: r.lng },
      distanceM: Math.round(r.distance_m),
      isOpenNow: isOpenAt(timingsOf(r), now),
    };
  }

  private media(key: string | null): Media | null {
    return key ? { key, url: this.storage.publicUrl(key) } : null;
  }
}

function timingsOf(r: { timings: unknown }) {
  const parsed = shopTimingsSchema.safeParse(r.timings);
  return parsed.success ? parsed.data : null;
}
