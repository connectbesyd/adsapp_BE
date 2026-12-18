import { Injectable } from '@nestjs/common';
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
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import {
  type BannerRow,
  bannersQuery,
  feedQuery,
  MAX_BANNERS_SHOWN,
  type OfferRow,
  type ShopColumns,
  type ShopRow,
  shopsQuery,
} from './browse-queries';
import { BrowseCache } from './browse-cache';
import { type FeedRankSettings, rank, rankByScore, roundPoint } from './browse-ranking';
import { savedOfferIds } from '../saves/saved-lookup';

/**
 * Guest browsing (U-04 – U-07, U-10): the offers and coupons feed, the shops
 * list / map and the area banners, 20 per page. The feed defaults to the
 * popular order (U-34: likes, nearness, freshness, Premium boost); the shops
 * list is nearest first. The location is used for this query only and never
 * stored. The whole ranked list is cached for 60 s (`BrowseCache`) and each
 * request reads only its page; per-user fields (`liked`, `saved`) are added after the
 * cache.
 */
@Injectable()
export class BrowseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: BrowseCache,
    private readonly storage: StorageService,
    private readonly settings: SettingsService,
  ) {}

  async feed(q: FeedQuery, userId?: string): Promise<FeedPage> {
    const p = roundPoint(q.lat, q.lng);
    const filters = {
      category: q.category,
      q: q.q?.toLowerCase(),
      openNow: q.openNow,
      type: q.type,
      discountType: q.discountType,
    };
    const page = await this.cache.nearbyPage(
      'feed',
      p,
      q.radiusKm,
      {
        category: filters.category,
        q: filters.q,
        type: filters.type,
        discount: q.discountType,
        open: q.openNow,
        sort: q.sort,
      },
      q.page,
      async () => {
        const settings = await this.rankSettings();
        const rows = await this.prisma.$queryRaw<OfferRow[]>(
          feedQuery(
            p,
            q.radiusKm * 1000,
            filters,
            q.sort === 'popular' ? { sort: 'popular', settings } : { sort: q.sort },
          ),
        );
        const now = new Date();
        // The SQL already keeps open shops only (PA-24); this re-check costs nothing.
        const open = rows.filter((r) => !q.openNow || isOpenAt(timingsOf(r), now));
        const ranked =
          q.sort === 'popular'
            ? rankByScore(open, offerSignals, settings, now)
            : rank(open, q.sort, (r) => r.published_at);
        return ranked.map((r) => this.feedItem(r, now));
      },
    );
    const ids = page.items.map((i) => i.offer.id);
    const shopIds = [...new Set(page.items.map((i) => i.shop.id))];
    const [liked, saved, follows] = await Promise.all([
      this.likedOffers(userId, ids),
      savedOfferIds(this.prisma, userId, ids),
      this.followedShops(userId, shopIds),
    ]);
    return {
      ...page,
      items: page.items.map((i) => ({
        ...i,
        liked: liked ? liked.has(i.offer.id) : null,
        saved: saved ? saved.has(i.offer.id) : null,
        following: follows ? follows.following.has(i.shop.id) : null,
        ownShop: follows?.own === i.shop.id,
      })),
    };
  }

  /**
   * Of these shops, the ones the caller follows, and the caller's own shop among them (owners
   * can't follow their own). Null for guests.
   */
  private async followedShops(
    userId: string | undefined,
    shopIds: string[],
  ): Promise<{ following: Set<string>; own: string | null } | null> {
    if (!userId) return null;
    if (shopIds.length === 0) return { following: new Set(), own: null };
    const [rows, own] = await Promise.all([
      this.prisma.follow.findMany({
        where: { userId, shopId: { in: shopIds } },
        select: { shopId: true },
      }),
      this.prisma.shop.findFirst({
        where: { ownerId: userId, id: { in: shopIds } },
        select: { id: true },
      }),
    ]);
    return { following: new Set(rows.map((r) => r.shopId)), own: own?.id ?? null };
  }

  /** The popular order's admin settings (A-09). */
  async rankSettings(): Promise<FeedRankSettings> {
    const s = await this.settings.get();
    return {
      distanceKm: s.feedDistanceKm,
      freshnessDays: s.feedFreshnessDays,
      premiumBoost: s.feedPremiumBoost,
    };
  }

  /** Which of these offers the user liked; null for guests. */
  private async likedOffers(
    userId: string | undefined,
    offerIds: string[],
  ): Promise<Set<string> | null> {
    if (!userId) return null;
    if (offerIds.length === 0) return new Set();
    const rows = await this.prisma.offerLike.findMany({
      where: { userId, offerId: { in: offerIds } },
      select: { offerId: true },
    });
    return new Set(rows.map((r) => r.offerId));
  }

  async shops(q: BrowseQuery): Promise<ShopPage> {
    const p = roundPoint(q.lat, q.lng);
    const filters = {
      category: q.category,
      q: q.q?.toLowerCase(),
      openNow: q.openNow,
      appointments: q.appointments,
      delivery: q.delivery,
    };
    return this.cache.nearbyPage(
      'shops',
      p,
      q.radiusKm,
      {
        category: filters.category,
        q: filters.q,
        open: q.openNow,
        appts: q.appointments,
        delivery: q.delivery,
        sort: q.sort,
      },
      q.page,
      async () => {
        const rows = await this.prisma.$queryRaw<ShopRow[]>(
          shopsQuery(p, q.radiusKm * 1000, filters, q.sort),
        );
        const now = new Date();
        // The SQL already keeps open shops only (PA-24); this re-check costs nothing.
        const open = rows.filter((r) => !q.openNow || isOpenAt(timingsOf(r), now));
        return rank(open, q.sort, (r) => r.went_live_at).map((r) => this.shopCard(r, now));
      },
    );
  }

  /**
   * Area banners (U-04): Premium shops' banners first, then by the score of
   * the offer each one opens (a banner that opens the shop scores as a new
   * post with no likes); the admin's sort order decides the rest.
   */
  async banners(q: Pick<BrowseQuery, 'lat' | 'lng' | 'radiusKm'>): Promise<BannerList> {
    const p = roundPoint(q.lat, q.lng);
    const banners = await this.cache.nearby('banners', p, q.radiusKm, {}, async () => {
      const { bannerReachKm } = await this.settings.get();
      const rows = await this.prisma.$queryRaw<BannerRow[]>(
        bannersQuery(p, q.radiusKm * 1000, bannerReachKm * 1000),
      );
      const now = new Date();
      const settings = await this.rankSettings();
      const signals = (b: BannerRow) => ({
        likes: Number(b.like_count),
        distanceM: Number(b.distance_m),
        liveAt: b.live_at,
        boosted: false,
      });
      const ranked = [
        ...rankByScore(
          rows.filter((b) => b.priority),
          signals,
          settings,
          now,
        ),
        ...rankByScore(
          rows.filter((b) => !b.priority),
          signals,
          settings,
          now,
        ),
      ].slice(0, MAX_BANNERS_SHOWN);
      return ranked.map((b) => ({
        id: b.id,
        image: this.media(b.image)!,
        shopSlug: b.shop_slug,
        offerId: b.offer_id,
      }));
    });
    return { banners };
  }

  private feedItem(r: OfferRow, now: Date): FeedItem {
    return {
      offer: {
        id: r.offer_id,
        kind: r.kind,
        couponDesign: r.coupon_design,
        title: r.title,
        poster: this.media(r.images?.[0] ?? null),
        images: (r.images ?? []).map((k) => this.media(k)!),
        likeCount: Number(r.like_count),
        discountType: r.discount_type,
        discountLabel: discountLabel({
          discountType: r.discount_type,
          discountValue: r.discount_value,
          buyQty: r.buy_qty,
          getQty: r.get_qty,
        }),
        validTo: r.valid_to.toISOString(),
        publishedAt: r.published_at?.toISOString() ?? null,
        premium: Boolean(r.premium_badge),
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
      liked: null,
      saved: null,
      following: null,
      ownShop: false,
    };
  }

  private shopCard(r: ShopRow, now: Date): ShopCard {
    return {
      ...this.shopSummary(r, now),
      signboardPhoto: this.media(r.signboard_photo),
      liveOffers: r.live_offers,
      liveCoupons: r.live_coupons,
      takesAppointments: r.takes_appointments === true,
      delivers: r.delivers === true,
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
    return key ? this.storage.media(key) : null;
  }
}

/** What the popular order (U-34) scores for an offer. */
export function offerSignals(r: OfferRow) {
  return {
    likes: Number(r.like_count),
    distanceM: Number(r.distance_m),
    liveAt: r.live_at,
    boosted: Boolean(r.priority),
  };
}

function timingsOf(r: { timings: unknown }) {
  const parsed = shopTimingsSchema.safeParse(r.timings);
  return parsed.success ? parsed.data : null;
}
