/**
 * Default plan limits (Free / Basic / Premium).
 * The `Plan` table is the source of truth at runtime; these defaults seed it.
 * See CLAUDE.md rule 4 and PRD §4.
 */

export type PlanCode = 'free' | 'basic' | 'premium';

/** Staff logins per plan besides the owner (S-18). Seeds `plans.max_staff`. */
export const DEFAULT_MAX_STAFF: Readonly<Record<PlanCode, number>> = {
  free: 0,
  basic: 1,
  premium: 1,
};

export interface PlanLimits {
  /**
   * Live offer posts at the same time (S-05): published and not yet ended,
   * 1 to 3 photos each. Drafts, paused, ended and removed offers don't count.
   */
  maxOffers: number;
  /** Coupons switched on and not expired at the same time (S-05). */
  maxCoupons: number;
  maxBanners: number;
  maxStaff: number;
  /**
   * The plan can buy the Delivery add-on; orders are home delivery only. True
   * for every plan by default (Free included): the add-on is separate from the plan.
   */
  deliveryAddonAllowed: boolean;
}

/** Fallback when a plan row is missing; the `Plan` table wins at runtime. */
export const DEFAULT_PLAN_LIMITS: Readonly<Record<PlanCode, PlanLimits>> = {
  free: {
    maxOffers: 0,
    maxCoupons: 0,
    maxBanners: 0,
    maxStaff: DEFAULT_MAX_STAFF.free,
    deliveryAddonAllowed: true,
  },
  basic: {
    maxOffers: 20,
    maxCoupons: 3,
    maxBanners: 0,
    maxStaff: DEFAULT_MAX_STAFF.basic,
    deliveryAddonAllowed: true,
  },
  premium: {
    maxOffers: 80,
    maxCoupons: 3,
    maxBanners: 3,
    maxStaff: DEFAULT_MAX_STAFF.premium,
    deliveryAddonAllowed: true,
  },
};

/** Offers need a paid plan (PRD §4). */
export function planAllowsOffers(code: PlanCode): boolean {
  return code !== 'free';
}

/** The Delivery add-on is bought and not expired (billing sets `deliveryAddonUntil`). */
export function deliveryAddonActive(
  shop: { deliveryAddonUntil: Date | string | null },
  now: Date = new Date(),
): boolean {
  return shop.deliveryAddonUntil != null && new Date(shop.deliveryAddonUntil) > now;
}

/**
 * Orders are home delivery only, and only with the Delivery add-on. A shop
 * takes orders while its plan allows the add-on, the add-on is active and the
 * owner has delivery switched on. Store items are only for these shops (S-06);
 * other shops publish offers and coupons only, and items they added earlier
 * are kept but hidden and read-only. `reason` says what is missing:
 * plan = the shop's plan can't buy the add-on (switched off in A-09; every
 * plan can by default), addon = buy the Delivery add-on, delivery_off =
 * switch delivery on in the delivery settings.
 */
export function ordersAccess(
  plan: { deliveryAddonAllowed: boolean },
  shop: { deliveryAddonUntil: Date | string | null; deliveryEnabled: boolean },
  now: Date = new Date(),
): { takesOrders: boolean; reason: 'plan' | 'addon' | 'delivery_off' | null } {
  if (!plan.deliveryAddonAllowed) return { takesOrders: false, reason: 'plan' };
  if (!deliveryAddonActive(shop, now)) return { takesOrders: false, reason: 'addon' };
  if (!shop.deliveryEnabled) return { takesOrders: false, reason: 'delivery_off' };
  return { takesOrders: true, reason: null };
}

export function shopTakesOrders(
  plan: { deliveryAddonAllowed: boolean },
  shop: { deliveryAddonUntil: Date | string | null; deliveryEnabled: boolean },
  now: Date = new Date(),
): boolean {
  return ordersAccess(plan, shop, now).takesOrders;
}
