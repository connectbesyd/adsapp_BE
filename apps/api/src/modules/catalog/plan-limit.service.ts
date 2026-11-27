import { HttpStatus, Injectable } from '@nestjs/common';
import {
  DEFAULT_PLAN_LIMITS,
  ErrorCode,
  type PlanCode,
  type PlanLimits,
  ordersAccess,
  planAllowsOffers,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/** What a plan limits (rule 4, S-05). */
export type LimitedResource = 'offer' | 'coupon';

const MESSAGES: Record<LimitedResource, { none: string; full: (n: number) => string }> = {
  offer: {
    none: 'Offers need the Basic or Premium plan.',
    full: (n) =>
      `Your plan allows ${n} live offers at a time. Upgrade, or pause or end an offer first.`,
  },
  coupon: {
    none: 'Coupons need the Basic or Premium plan.',
    full: (n) => `Your plan allows ${n} active coupons at a time. Upgrade, or turn one off first.`,
  },
};

/**
 * The offers that take one of the plan's offer slots: published (`active`)
 * and not past their end date. Drafts, paused, ended and removed offers don't
 * count; nothing marks an expired offer `ended`, hence the date.
 */
export function offerSlotsWhere(shopId: string, now = new Date()) {
  return { shopId, status: 'active', validTo: { gt: now } } satisfies Prisma.OfferWhereInput;
}

/**
 * Plan limits (rule 4, S-05), checked on the server for every publish or
 * switch-on, with an upgrade hint (PLAN_LIMIT_REACHED { resource, limit, plan }).
 *  - offer: needs a paid plan; live offer posts (`offerSlotsWhere`), at most
 *    Plan.maxOffers. Checked when an offer is published or resumed; a draft
 *    takes no slot.
 *  - coupon: coupons switched on, not expired, on offers not ended or removed,
 *    at most Plan.maxCoupons.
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
    const plan = await this.limits(tx, shopId);

    if (resource === 'offer' && !planAllowsOffers(plan.code)) {
      throw planLimitReached('offer', 0, plan.code);
    }

    const limit = resource === 'offer' ? plan.maxOffers : plan.maxCoupons;
    const exclude = options.excludeId ? { id: { not: options.excludeId } } : {};
    const used =
      resource === 'offer'
        ? await tx.offer.count({ where: { ...offerSlotsWhere(shopId), ...exclude } })
        : await tx.coupon.count({
            where: {
              shopId,
              isActive: true,
              expiresAt: { gt: new Date() },
              offer: { status: { notIn: ['ended', 'removed'] } },
              ...exclude,
            },
          });
    if (used + (options.adding ?? 1) > limit) throw planLimitReached(resource, limit, plan.code);
  }

  /** Offers need a paid plan. Saving a draft takes no slot (see assertCanAdd). */
  async assertOffersAllowed(db: Tx, shopId: string): Promise<void> {
    const { planCode } = await db.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { planCode: true },
    });
    if (!planAllowsOffers(planCode)) throw planLimitReached('offer', 0, planCode);
  }

  /** The shop's current plan limits (Plan table, else the defaults). */
  async limits(db: Tx, shopId: string): Promise<{ code: PlanCode } & PlanLimits> {
    const { planCode } = await db.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { planCode: true },
    });
    const plan = await db.plan.findUnique({
      where: { code: planCode },
      select: {
        maxOffers: true,
        maxCoupons: true,
        maxBanners: true,
        maxStaff: true,
        deliveryAddonAllowed: true,
      },
    });
    return { code: planCode, ...(plan ?? DEFAULT_PLAN_LIMITS[planCode]) };
  }

  /**
   * Store items are only for shops that take orders (S-06): home delivery with
   * an active Delivery add-on, switched on. `reason` says what to fix.
   */
  async itemsAccess(
    db: Tx,
    shopId: string,
  ): Promise<{ enabled: boolean; reason: 'plan' | 'addon' | 'delivery_off' | null }> {
    const shop = await db.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { deliveryAddonUntil: true, deliveryEnabled: true },
    });
    const plan = await this.limits(db, shopId);
    const { takesOrders, reason } = ordersAccess(plan, shop);
    return { enabled: takesOrders, reason };
  }

  /** Throws ITEMS_NEED_ORDERS unless the shop takes orders. */
  async assertItemsAllowed(db: Tx, shopId: string): Promise<void> {
    const { enabled, reason } = await this.itemsAccess(db, shopId);
    if (enabled) return;
    const message = {
      plan: "Store items are for shops that take delivery orders, and the Delivery add-on isn't available on your plan.",
      addon: 'Store items are for shops that take delivery orders. Buy the Delivery add-on first.',
      delivery_off:
        'Store items are for shops that take delivery orders. Switch delivery on in your delivery settings.',
    }[reason ?? 'plan'];
    throw new AppError(ErrorCode.ITEMS_NEED_ORDERS, message, HttpStatus.FORBIDDEN, { reason });
  }
}

export function planLimitReached(
  resource: LimitedResource,
  limit: number,
  plan: PlanCode,
): AppError {
  const text = limit === 0 ? MESSAGES[resource].none : MESSAGES[resource].full(limit);
  return new AppError(ErrorCode.PLAN_LIMIT_REACHED, text, HttpStatus.FORBIDDEN, {
    resource,
    limit,
    plan,
  });
}
