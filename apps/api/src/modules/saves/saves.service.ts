import { HttpStatus, Injectable } from '@nestjs/common';
import {
  discountLabel,
  ErrorCode,
  SAVE_LIMITS,
  SAVE_RATE_LIMIT,
  type SavedOfferPage,
  type SavedShopPage,
  type SaveState,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';

type SaveKind = 'offer' | 'shop';

const limitReached = (kind: SaveKind, limit: number) =>
  new AppError(
    ErrorCode.SAVE_LIMIT_REACHED,
    `You can save up to ${limit} ${kind === 'offer' ? 'offers' : 'shops'}. Remove some to save more.`,
    HttpStatus.CONFLICT,
    { kind, limit },
  );

/**
 * Saved offers and shops (U-39): a private bookmark list. No count is kept and
 * the shop is never told, so owners may save their own shop's posts too.
 * Saving twice or removing twice is a no-op. Only a live offer post (not a
 * coupon-only post) of a live shop,
 * or a live shop, can be saved; removing always works. Each list holds at most
 * `SAVE_LIMITS` rows (checked before the insert; two saves at the same moment
 * may pass it by one, which is harmless).
 */
@Injectable()
export class SavesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly storage: StorageService,
  ) {}

  async saveOffer(userId: string, offerId: string): Promise<SaveState> {
    await this.limit(userId);
    const now = new Date();
    const offer = await this.prisma.offer.findFirst({
      where: {
        id: offerId,
        // Offer posts only: coupon-only posts aren't saved (decided 12 Dec 2026).
        kind: 'offer',
        status: 'active',
        validFrom: { lte: now },
        validTo: { gt: now },
        shop: { status: 'live' },
      },
      select: { id: true },
    });
    if (!offer) {
      throw new AppError(
        ErrorCode.NOT_FOUND,
        'This offer has ended or is not available.',
        HttpStatus.NOT_FOUND,
      );
    }
    const already = await this.prisma.savedOffer.findUnique({
      where: { userId_offerId: { userId, offerId } },
      select: { userId: true },
    });
    if (already) return { saved: true };
    const count = await this.prisma.savedOffer.count({ where: { userId } });
    if (count >= SAVE_LIMITS.MAX_OFFERS) throw limitReached('offer', SAVE_LIMITS.MAX_OFFERS);
    await this.prisma.savedOffer.createMany({ data: [{ userId, offerId }], skipDuplicates: true });
    return { saved: true };
  }

  async unsaveOffer(userId: string, offerId: string): Promise<SaveState> {
    await this.limit(userId);
    await this.prisma.savedOffer.deleteMany({ where: { userId, offerId } });
    return { saved: false };
  }

  async saveShop(userId: string, shopId: string): Promise<SaveState> {
    await this.limit(userId);
    const shop = await this.prisma.shop.findFirst({
      where: { id: shopId, status: 'live' },
      select: { id: true },
    });
    if (!shop) {
      throw new AppError(
        ErrorCode.NOT_FOUND,
        'This shop is not on Adsapp right now.',
        HttpStatus.NOT_FOUND,
      );
    }
    const already = await this.prisma.savedShop.findUnique({
      where: { userId_shopId: { userId, shopId } },
      select: { userId: true },
    });
    if (already) return { saved: true };
    const count = await this.prisma.savedShop.count({ where: { userId } });
    if (count >= SAVE_LIMITS.MAX_SHOPS) throw limitReached('shop', SAVE_LIMITS.MAX_SHOPS);
    await this.prisma.savedShop.createMany({ data: [{ userId, shopId }], skipDuplicates: true });
    return { saved: true };
  }

  async unsaveShop(userId: string, shopId: string): Promise<SaveState> {
    await this.limit(userId);
    await this.prisma.savedShop.deleteMany({ where: { userId, shopId } });
    return { saved: false };
  }

  /** Saved offers, newest save first, 20 a page; ended ones say `available: false`. */
  async offers(userId: string, page: number): Promise<SavedOfferPage> {
    const size = SAVE_LIMITS.PAGE_SIZE;
    const rows = await this.prisma.savedOffer.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { offerId: 'desc' }],
      skip: (page - 1) * size,
      take: size + 1,
      select: {
        createdAt: true,
        offer: {
          select: {
            id: true,
            kind: true,
            couponDesign: true,
            title: true,
            images: true,
            status: true,
            validFrom: true,
            validTo: true,
            discountType: true,
            discountValue: true,
            buyQty: true,
            getQty: true,
            coupon: {
              select: {
                id: true,
                isActive: true,
                expiresAt: true,
                claimedCount: true,
                totalLimit: true,
              },
            },
            shop: { select: { id: true, slug: true, name: true, logo: true, status: true } },
          },
        },
      },
    });
    const shown = rows.slice(0, size);
    const claimed = await this.claimedCoupons(
      userId,
      shown.flatMap((r) =>
        r.offer.kind === 'coupon' && r.offer.coupon ? [r.offer.coupon.id] : [],
      ),
    );
    const now = new Date();
    return {
      items: shown.map(({ createdAt, offer: o }) => ({
        offer: {
          id: o.id,
          kind: o.kind,
          couponDesign: o.couponDesign,
          title: o.title,
          poster: o.images[0] ? this.storage.media(o.images[0]) : null,
          discountLabel: discountLabel(o),
          validTo: o.validTo.toISOString(),
        },
        shop: {
          id: o.shop.id,
          slug: o.shop.slug,
          name: o.shop.name,
          logo: o.shop.logo ? this.storage.media(o.shop.logo) : null,
        },
        available: offerOpens(o, now, claimed),
        savedAt: createdAt.toISOString(),
      })),
      page,
      hasMore: rows.length > size,
    };
  }

  /** Saved shops, newest save first, 20 a page. */
  async shops(userId: string, page: number): Promise<SavedShopPage> {
    const size = SAVE_LIMITS.PAGE_SIZE;
    const rows = await this.prisma.savedShop.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { shopId: 'desc' }],
      skip: (page - 1) * size,
      take: size + 1,
      select: {
        createdAt: true,
        shop: {
          select: {
            id: true,
            slug: true,
            name: true,
            logo: true,
            status: true,
            addressLine: true,
            category: { select: { slug: true, name: true } },
          },
        },
      },
    });
    return {
      items: rows.slice(0, size).map(({ createdAt, shop: s }) => ({
        id: s.id,
        slug: s.slug,
        name: s.name,
        logo: s.logo ? this.storage.media(s.logo) : null,
        category: s.category,
        addressLine: s.addressLine,
        isLive: s.status === 'live',
        savedAt: createdAt.toISOString(),
      })),
      page,
      hasMore: rows.length > size,
    };
  }

  private async claimedCoupons(userId: string, couponIds: string[]): Promise<Set<string>> {
    if (couponIds.length === 0) return new Set();
    const rows = await this.prisma.couponClaim.findMany({
      where: { userId, couponId: { in: couponIds } },
      select: { couponId: true },
    });
    return new Set(rows.map((r) => r.couponId));
  }

  private limit(userId: string): Promise<void> {
    return this.rateLimit.consume(
      `save:${userId}`,
      SAVE_RATE_LIMIT.limit,
      SAVE_RATE_LIMIT.windowSeconds,
      'You are saving very fast. Please wait a moment.',
    );
  }
}

interface OfferForState {
  kind: 'offer' | 'coupon';
  status: string;
  validFrom: Date;
  validTo: Date;
  coupon: {
    id: string;
    isActive: boolean;
    expiresAt: Date;
    claimedCount: number;
    totalLimit: number;
  } | null;
  shop: { status: string };
}

/**
 * Whether the offer page would open now (the same rule as the public offer
 * page): a live offer of a live shop; a coupon-only post also needs its coupon
 * still claimable, or the caller to have claimed it already.
 */
export function offerOpens(o: OfferForState, now: Date, claimed: Set<string>): boolean {
  if (o.shop.status !== 'live' || o.status !== 'active') return false;
  if (o.validFrom > now || o.validTo <= now) return false;
  if (o.kind === 'offer') return true;
  const c = o.coupon;
  if (!c) return false;
  const live = c.isActive && c.expiresAt > now && c.claimedCount < c.totalLimit;
  return live || claimed.has(c.id);
}
