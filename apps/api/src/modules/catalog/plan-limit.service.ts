import { HttpStatus, Injectable } from '@nestjs/common';
import {
  BANNER_SLOT_STATUSES,
  bannerLimitFor,
  ErrorCode,
  type PlanCode,
  ordersAccess,
  planAllowsOffers,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { type ShopPackage, shopPackage } from '../billing/shop-package';

type Tx = Prisma.TransactionClient;

/** What a package limits (rule 4, S-05). */
export type LimitedResource = 'offer' | 'coupon' | 'shop_video' | 'banner';

const MESSAGES: Record<LimitedResource, { none: string; full: (n: number) => string }> = {
  offer: {
    none: "Your package doesn't include offer posts. Choose a paid package.",
    full: (n) =>
      `Your package allows ${n} live offers at a time. Upgrade, or pause or end an offer first.`,
  },
  coupon: {
    none: "Your package doesn't include coupons. Choose a package with coupons.",
    full: (n) =>
      `Your package allows ${n} active coupons at a time. Upgrade, or turn one off first.`,
  },
  shop_video: {
    none: "Your package doesn't include shop videos. Choose a package with videos.",
    full: (n) =>
      `Your package allows ${n} shop videos at a time. Upgrade, or hide or delete a video first.`,
  },
  banner: {
    none: 'Banners come with Premium packages. Upgrade to Premium to add banners.',
    full: (n) => `Your package allows ${n} banners at a time. End a banner first.`,
  },
};

/**
 * Banners that take one of the package's slots: waiting for review, approved
 * or paused by Adsapp, and not past their end. Rejected, removed and ended
 * banners don't count.
 */
export function bannerSlotsWhere(shopId: string, now = new Date()) {
  return {
    shopId,
    status: { in: [...BANNER_SLOT_STATUSES] },
    endsAt: { gt: now },
  } satisfies Prisma.BannerWhereInput;
}

/** Shop videos that take one of the plan's slots (S-20): live and not hidden by the owner. */
export function shopVideoSlotsWhere(shopId: string) {
  return {
    shopId,
    byShop: true,
    status: 'live',
    hiddenByOwner: false,
  } satisfies Prisma.CreatorVideoWhereInput;
}

/**
 * The offer posts that take one of the plan's offer slots: published
 * (`active`) and not past their end date. Coupon-only posts take a coupon
 * slot instead. Drafts, paused, ended and removed offers don't
 * count; nothing marks an expired offer `ended`, hence the date.
 */
export function offerSlotsWhere(shopId: string, now = new Date()) {
  return {
    shopId,
    kind: 'offer',
    status: 'active',
    validTo: { gt: now },
  } satisfies Prisma.OfferWhereInput;
}

/**
 * Package limits (rule 4, S-05), checked on the server for every publish or
 * switch-on, with an upgrade hint (PLAN_LIMIT_REACHED { resource, limit, plan,
 * package }). Every limit is the shop's package's (A-09), never the level's.
 *  - offer: needs a paid package; live offer posts (`offerSlotsWhere`), at
 *    most Package.maxOffers. Checked when an offer is published or resumed; a
 *    draft takes no slot.
 *  - coupon: coupons switched on, not expired, on offers not ended or removed,
 *    at most Package.maxCoupons.
 *  - shop_video: live shop videos, at most Package.maxShopVideos.
 *  - banner: Premium packages only; banners in use (`bannerSlotsWhere`), at
 *    most Package.maxBanners.
 * Store items aren't limited by the plan, only by whether the shop takes
 * orders (`assertItemsAllowed`).
 * Call inside a transaction: the shop row is locked so two parallel requests
 * can't both pass the check.
 */
@Injectable()
export class PlanLimitService {
  async assertCanAdd(
    tx: Tx,
    shopId: string,
    resource: LimitedResource,
    options: { excludeId?: string; adding?: number } = {},
  ): Promise<void> {
    await tx.$queryRaw`SELECT 1 FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
    const pkg = await this.limits(tx, shopId);

    if (resource === 'offer' && !planAllowsOffers(pkg.planCode)) {
      throw planLimitReached('offer', 0, pkg);
    }

    const limit = {
      offer: pkg.maxOffers,
      coupon: pkg.maxCoupons,
      shop_video: pkg.maxShopVideos,
      banner: bannerLimitFor(pkg.planCode, pkg.maxBanners),
    }[resource];
    const exclude = options.excludeId ? { id: { not: options.excludeId } } : {};
    const used =
      resource === 'offer'
        ? await tx.offer.count({ where: { ...offerSlotsWhere(shopId), ...exclude } })
        : resource === 'shop_video'
          ? await tx.creatorVideo.count({ where: { ...shopVideoSlotsWhere(shopId), ...exclude } })
          : resource === 'banner'
            ? await tx.banner.count({ where: { ...bannerSlotsWhere(shopId), ...exclude } })
            : await tx.coupon.count({
                where: {
                  shopId,
                  isActive: true,
                  expiresAt: { gt: new Date() },
                  offer: { status: { notIn: ['ended', 'removed'] } },
                  ...exclude,
                },
              });
    if (used + (options.adding ?? 1) > limit) throw planLimitReached(resource, limit, pkg);
  }

  /** Offers need a paid package with posts. Saving a draft takes no slot (see assertCanAdd). */
  async assertOffersAllowed(db: Tx, shopId: string): Promise<void> {
    const pkg = await this.limits(db, shopId);
    if (!planAllowsOffers(pkg.planCode) || pkg.maxOffers === 0) {
      throw planLimitReached('offer', 0, pkg);
    }
  }

  /**
   * Coupon-only posts need a package with coupons (Package.maxCoupons > 0).
   * Saving a draft takes no slot: switching the coupon on and publishing do.
   */
  async assertCouponsAllowed(db: Tx, shopId: string): Promise<void> {
    const pkg = await this.limits(db, shopId);
    if (pkg.maxCoupons === 0) throw planLimitReached('coupon', 0, pkg);
  }

  /** The shop's package: its limits and flags (A-09). */
  limits(db: Tx, shopId: string): Promise<ShopPackage> {
    return shopPackage(db, shopId);
  }

  /**
   * How many store items the shop may have: its package's `maxItems`, never
   * above the platform ceiling (`maxItemsPerShop`). A package without Delivery
   * that still has Delivery on from another paid row (an upgrade's overlap)
   * gets the ceiling, so its items aren't blocked for those days.
   */
  async itemLimit(
    db: Tx,
    shopId: string,
    ceiling: number,
  ): Promise<{ limit: number; by: 'package' | 'platform' }> {
    const pkg = await this.limits(db, shopId);
    if (!pkg.includesDelivery || pkg.maxItems >= ceiling) return { limit: ceiling, by: 'platform' };
    return { limit: pkg.maxItems, by: 'package' };
  }

  /**
   * Store items are only for shops that take orders (S-06): home delivery,
   * with a package that includes Delivery, switched on. `reason` says what to fix.
   */
  async itemsAccess(
    db: Tx,
    shopId: string,
  ): Promise<{ enabled: boolean; reason: 'addon' | 'delivery_off' | null }> {
    const shop = await db.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { deliveryAddonUntil: true, deliveryEnabled: true },
    });
    const { takesOrders, reason } = ordersAccess(shop);
    return { enabled: takesOrders, reason };
  }

  /** Throws ITEMS_NEED_ORDERS unless the shop takes orders. */
  async assertItemsAllowed(db: Tx, shopId: string): Promise<void> {
    const { enabled, reason } = await this.itemsAccess(db, shopId);
    if (enabled) return;
    const message = {
      addon:
        'Store items are for shops that take delivery orders. Choose a package with Delivery first.',
      delivery_off:
        'Store items are for shops that take delivery orders. Switch delivery on in your delivery settings.',
    }[reason ?? 'addon'];
    throw new AppError(ErrorCode.ITEMS_NEED_ORDERS, message, HttpStatus.FORBIDDEN, { reason });
  }
}

export function planLimitReached(
  resource: LimitedResource,
  limit: number,
  pkg: { planCode: PlanCode; code: string },
): AppError {
  const text = limit === 0 ? MESSAGES[resource].none : MESSAGES[resource].full(limit);
  return new AppError(ErrorCode.PLAN_LIMIT_REACHED, text, HttpStatus.FORBIDDEN, {
    resource,
    limit,
    plan: pkg.planCode,
    package: pkg.code,
  });
}
