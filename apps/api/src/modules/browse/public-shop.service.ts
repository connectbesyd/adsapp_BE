import { HttpStatus, Injectable } from '@nestjs/common';
import {
  appointmentsAccess,
  deliveryHoursSchema,
  discountLabel,
  ErrorCode,
  isDeliveringAt,
  isShopId,
  isOpenAt,
  ITEM_LIMITS,
  type Media,
  type OfferPage,
  type PublicItem,
  type PublicItemPage,
  type PublicOffer,
  type PublicDelivery,
  type PublicShop,
  shopTakesOrders,
  type TaggedEvent,
  type ShopTimings,
  shopTimingsSchema,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { readSchedule } from '../appointments/appointment-days';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { placeRefs } from '../places/places.service';
import { StorageService } from '../../infra/storage/storage.module';
import { discountPercent, toVariant } from '../catalog/catalog.mapper';
import { savedOfferIds, shopSaved } from '../saves/saved-lookup';
import { toSocialLinks } from '../shops/shop.mapper';

const liveOfferWhere = (now: Date): Prisma.OfferWhereInput => ({
  status: 'active',
  validFrom: { lte: now },
  validTo: { gt: now },
});

/** Whether a coupon can still be claimed now. */
function couponLive(c: OfferRow['coupon'], now: Date): boolean {
  return !!c && c.isActive && c.expiresAt > now && c.claimedCount < c.totalLimit;
}

/**
 * An offer post always shows; a coupon-only post only while its coupon can be
 * claimed, or to someone who already claimed it (so they can open it again).
 */
function postShown(o: OfferRow, now: Date, claimed: Set<string>): boolean {
  if (o.kind === 'offer') return true;
  return couponLive(o.coupon, now) || (!!o.coupon && claimed.has(o.coupon.id));
}

const offerInclude = {
  coupon: true,
  items: { select: { item: { select: { id: true, name: true, isHidden: true } } } },
} satisfies Prisma.OfferInclude;

type OfferRow = Prisma.OfferGetPayload<{ include: typeof offerInclude }>;

/** A live shop by its slug, or by its id (the shop's QR code holds the id). */
export function liveShopWhere(slugOrId: string): Prisma.ShopWhereInput {
  return isShopId(slugOrId) ? { id: slugOrId, status: 'live' } : { slug: slugOrId, status: 'live' };
}

/**
 * The public shop page (U-08, U-09) and a shared offer (U-19). Only `live`
 * shops and live offers are shown; anything else is NOT_FOUND. Logged-in
 * visitors also see whether they follow the shop and which coupons they have.
 */
@Injectable()
export class PublicShopService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async shop(slug: string, userId?: string): Promise<PublicShop> {
    const now = new Date();
    const shop = await this.prisma.shop.findFirst({
      where: liveShopWhere(slug),
      include: {
        category: { select: { slug: true, name: true } },
        offers: {
          where: liveOfferWhere(now),
          orderBy: { publishedAt: 'desc' },
          include: offerInclude,
        },
        appointmentSettings: { select: { enabled: true } },
        package: { select: { premiumBadge: true } },
        appointmentQueues: {
          where: { active: true, disabledAt: null, archivedAt: null },
          select: { schedule: true },
        },
      },
    });
    if (!shop) throw notFound('This shop is not on Adsapp right now.');
    const premium = shop.package?.premiumBadge ?? false;

    const offerIds = shop.offers.map((o) => o.id);
    const [location, following, claimed, liked, saved, isSaved, events, places] = await Promise.all(
      [
        this.location(shop.id),
        userId
          ? this.prisma.follow.findUnique({
              where: { userId_shopId: { userId, shopId: shop.id } },
              select: { userId: true },
            })
          : null,
        this.claimedCoupons(userId, shop.offers),
        this.likedOffers(userId, shop.offers),
        savedOfferIds(this.prisma, userId, offerIds),
        shopSaved(this.prisma, userId, shop.id),
        this.taggedEvents(shop.id, now),
        placeRefs(this.prisma, [shop.pincode]),
      ],
    );
    const timings = parseTimings(shop.timings);
    // Items are shown only while the shop takes orders (S-06); otherwise they
    // stay hidden and aren't even read. Only the first page comes with the shop (LIM-15).
    const itemsShown = this.takesOrders(shop);
    const firstItems = itemsShown
      ? await this.itemPage(shop.id, 1)
      : { items: [], page: 1, hasMore: false };

    return {
      id: shop.id,
      slug: shop.slug,
      name: shop.name,
      description: shop.description,
      category: shop.category,
      place: shop.pincode ? (places.get(shop.pincode) ?? null) : null,
      logo: this.media(shop.logo),
      signboardPhoto: this.media(shop.signboardPhoto),
      bannerImage: this.media(shop.bannerImage),
      photos: shop.photos.map((k) => this.media(k)!),
      location,
      addressLine: shop.addressLine,
      landmark: shop.landmark,
      pincode: shop.pincode,
      timings,
      isOpenNow: isOpenAt(timings, now),
      whatsapp: shop.whatsapp,
      landline: shop.landline,
      social: toSocialLinks(shop),
      followerCount: shop.followerCount,
      isFollowing: userId ? following !== null : null,
      isOwner: !!userId && userId === shop.ownerId,
      isSaved,
      delivery: this.delivery(shop, itemsShown, timings, now),
      takesAppointments: appointmentsAccess(
        shop,
        shop.appointmentSettings,
        shop.appointmentQueues.map((q) => ({ schedule: readSchedule(q.schedule) })),
        now,
      ).open,
      offers: shop.offers
        .filter((o) => postShown(o, now, claimed))
        .map((o) => this.offer(o, now, userId ? claimed : null, liked, saved, itemsShown, premium)),
      items: firstItems.items,
      itemsHasMore: firstItems.hasMore,
      events,
    };
  }

  /** More items of a live shop that takes orders (LIM-15); none otherwise. */
  async items(slug: string, page: number): Promise<PublicItemPage> {
    const shop = await this.prisma.shop.findFirst({
      where: liveShopWhere(slug),
      select: { id: true, deliveryAddonUntil: true, deliveryEnabled: true },
    });
    if (!shop) throw notFound('This shop is not on Adsapp right now.');
    if (!this.takesOrders(shop)) return { items: [], page, hasMore: false };
    return this.itemPage(shop.id, page);
  }

  /** Visible items, offer items first (U-09), then the shop's order; 50 a page. */
  private async itemPage(shopId: string, page: number): Promise<PublicItemPage> {
    const size = ITEM_LIMITS.PAGE_SIZE;
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        name: string;
        description: string | null;
        category: string | null;
        photo: string | null;
        price: number;
        offer_price: number | null;
        in_stock: boolean;
        option_names: string[];
      }[]
    >`
      SELECT id, name, description, category, photo, price, offer_price, in_stock, option_names
      FROM items WHERE shop_id = ${shopId}::uuid AND NOT is_hidden
      ORDER BY (offer_price IS NULL), sort_order, name, id
      LIMIT ${size + 1} OFFSET ${(page - 1) * size}`;
    const pageRows = rows.slice(0, size);
    const variants = await this.prisma.itemVariant.findMany({
      where: { itemId: { in: pageRows.map((i) => i.id) } },
      orderBy: { sortOrder: 'asc' },
    });
    const sizesOf = new Map<string, typeof variants>();
    for (const v of variants) sizesOf.set(v.itemId, [...(sizesOf.get(v.itemId) ?? []), v]);
    const items: PublicItem[] = pageRows.map((i) => {
      const sizes = sizesOf.get(i.id) ?? [];
      return {
        id: i.id,
        name: i.name,
        description: i.description,
        category: i.category,
        photo: this.media(i.photo),
        price: i.price,
        offerPrice: i.offer_price,
        discountPercent: discountPercent(i.price, i.offer_price),
        isOfferItem: i.offer_price !== null,
        inStock: i.in_stock && (sizes.length === 0 || sizes.some((v) => v.inStock)),
        optionNames: sizes.length > 0 ? i.option_names : [],
        variants: sizes.map(toVariant),
      };
    });
    return { items, page, hasMore: rows.length > size };
  }

  /** Live events the owner tagged to this shop (U-30), soonest first. */
  private async taggedEvents(shopId: string, now: Date): Promise<TaggedEvent[]> {
    const rows = await this.prisma.localEvent.findMany({
      where: { shopId, status: 'live', endsAt: { gt: now }, user: { status: 'active' } },
      orderBy: { startsAt: 'asc' },
      take: 10,
      select: {
        id: true,
        title: true,
        startsAt: true,
        endsAt: true,
        placeName: true,
        images: true,
        likeCount: true,
      },
    });
    return rows.map((e) => ({
      id: e.id,
      title: e.title,
      startsAt: e.startsAt.toISOString(),
      endsAt: e.endsAt.toISOString(),
      placeName: e.placeName,
      poster: this.media(e.images?.[0] ?? null),
      likeCount: e.likeCount,
    }));
  }

  async offerPage(offerId: string, userId?: string): Promise<OfferPage> {
    const now = new Date();
    const offer = await this.prisma.offer.findFirst({
      where: { id: offerId, ...liveOfferWhere(now), shop: { status: 'live' } },
      include: {
        ...offerInclude,
        shop: {
          select: {
            id: true,
            slug: true,
            name: true,
            logo: true,
            addressLine: true,
            timings: true,
            planCode: true,
            deliveryAddonUntil: true,
            deliveryEnabled: true,
            ownerId: true,
            package: { select: { premiumBadge: true } },
          },
        },
      },
    });
    if (!offer) throw notFound('This offer has ended or is not available.');
    const itemsShown = this.takesOrders(offer.shop);
    const [location, claimed, liked, saved, follow] = await Promise.all([
      this.location(offer.shop.id),
      this.claimedCoupons(userId, [offer]),
      this.likedOffers(userId, [offer]),
      savedOfferIds(this.prisma, userId, [offer.id]),
      userId
        ? this.prisma.follow.findUnique({
            where: { userId_shopId: { userId, shopId: offer.shop.id } },
            select: { userId: true },
          })
        : null,
    ]);
    if (!postShown(offer, now, claimed)) {
      throw notFound('This coupon has ended or is not available.');
    }
    return {
      ...this.offer(
        offer,
        now,
        userId ? claimed : null,
        liked,
        saved,
        itemsShown,
        offer.shop.package?.premiumBadge ?? false,
      ),
      shop: {
        id: offer.shop.id,
        slug: offer.shop.slug,
        name: offer.shop.name,
        logo: this.media(offer.shop.logo),
        addressLine: offer.shop.addressLine,
        location,
        isOpenNow: isOpenAt(parseTimings(offer.shop.timings), now),
        following: userId ? follow !== null : null,
        ownShop: userId === offer.shop.ownerId,
      },
    };
  }

  private offer(
    o: OfferRow,
    now: Date,
    claimed: Set<string> | null,
    liked: Set<string> | null,
    saved: Set<string> | null,
    itemsShown: boolean,
    /** The shop's package shows the Premium label. */
    premium: boolean,
  ): PublicOffer {
    const c = o.coupon;
    const live = couponLive(c, now);
    return {
      id: o.id,
      kind: o.kind,
      couponDesign: o.couponDesign,
      title: o.title,
      poster: this.media(o.images?.[0] ?? null),
      images: (o.images ?? []).map((k) => this.media(k)!),
      likeCount: o.likeCount,
      liked: liked ? liked.has(o.id) : null,
      saved: saved ? saved.has(o.id) : null,
      discountType: o.discountType,
      discountLabel: discountLabel(o),
      validFrom: o.validFrom.toISOString(),
      validTo: o.validTo.toISOString(),
      publishedAt: o.publishedAt?.toISOString() ?? null,
      premium,
      terms: o.terms,
      items: (itemsShown ? o.items : [])
        .filter((i) => !i.item.isHidden)
        .map(({ item }) => ({ id: item.id, name: item.name })),
      coupon:
        c && (live || claimed?.has(c.id))
          ? {
              id: c.id,
              remaining: Math.max(0, c.totalLimit - c.claimedCount),
              expiresAt: c.expiresAt.toISOString(),
              claimed: claimed ? claimed.has(c.id) : null,
              limit: c.totalLimit,
            }
          : null,
    };
  }

  /** Whether the shop takes orders, so its items are shown (S-06). */
  private takesOrders(shop: {
    deliveryAddonUntil: Date | null;
    deliveryEnabled: boolean;
  }): boolean {
    return shopTakesOrders(shop);
  }

  /** Delivery details while the shop takes delivery orders, else null. */
  private delivery(
    shop: {
      deliveryRadiusM: number | null;
      deliveryFee: number | null;
      minOrderValue: number | null;
      freeDeliveryAbove: number | null;
      deliveryTimeMin: number | null;
      deliveryTimeMax: number | null;
      deliveryHours: unknown;
    },
    live: boolean,
    timings: ShopTimings | null,
    now: Date,
  ): PublicDelivery | null {
    if (!live || shop.deliveryRadiusM == null) return null;
    const parsed = deliveryHoursSchema.safeParse(shop.deliveryHours);
    const hours = parsed.success ? parsed.data : null;
    return {
      radiusM: shop.deliveryRadiusM,
      fee: shop.deliveryFee ?? 0,
      minOrderValue: shop.minOrderValue,
      freeDeliveryAbove: shop.freeDeliveryAbove,
      timeMinMinutes: shop.deliveryTimeMin,
      timeMaxMinutes: shop.deliveryTimeMax,
      hours,
      deliversNow: isDeliveringAt(timings, hours, now),
    };
  }

  /** Coupon ids among these offers that the user already claimed. */
  private async claimedCoupons(
    userId: string | undefined,
    offers: OfferRow[],
  ): Promise<Set<string>> {
    const couponIds = offers.flatMap((o) => (o.coupon ? [o.coupon.id] : []));
    if (!userId || couponIds.length === 0) return new Set();
    const rows = await this.prisma.couponClaim.findMany({
      where: { userId, couponId: { in: couponIds } },
      select: { couponId: true },
    });
    return new Set(rows.map((r) => r.couponId));
  }

  /** Offer ids among these that the user liked (U-29); null for guests. */
  private async likedOffers(
    userId: string | undefined,
    offers: OfferRow[],
  ): Promise<Set<string> | null> {
    if (!userId) return null;
    if (offers.length === 0) return new Set();
    const rows = await this.prisma.offerLike.findMany({
      where: { userId, offerId: { in: offers.map((o) => o.id) } },
      select: { offerId: true },
    });
    return new Set(rows.map((r) => r.offerId));
  }

  private async location(shopId: string): Promise<{ lat: number; lng: number } | null> {
    const rows = await this.prisma.$queryRaw<{ lat: number; lng: number }[]>`
      SELECT ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
      FROM shops WHERE id = ${shopId}::uuid AND location IS NOT NULL`;
    return rows[0] ?? null;
  }

  private media(key: string | null): Media | null {
    return key ? this.storage.media(key) : null;
  }
}

function parseTimings(value: unknown) {
  const parsed = shopTimingsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function notFound(message: string): AppError {
  return new AppError(ErrorCode.NOT_FOUND, message, HttpStatus.NOT_FOUND);
}
