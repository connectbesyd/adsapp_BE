/**
 * Plan levels and package limits. See CLAUDE.md rule 4 and PRD §4.
 *
 * A shop buys one package (packages.ts). Every limit and feature flag lives on
 * the package and is set by the super admin (A-09); the level only orders the
 * packages (to tell an upgrade from a downgrade) and groups them on screen.
 */

/** Plan levels, lowest first. "Starter" is the 5-post level; it is only sold with Appointments and/or Delivery. */
export type PlanCode = 'free' | 'starter' | 'basic' | 'premium';

export const PLAN_CODES = ['free', 'starter', 'basic', 'premium'] as const;

/** Display names of the levels (seed; the admin can rename them). */
export const PLAN_LEVEL_NAMES: Readonly<Record<PlanCode, string>> = {
  free: 'Free',
  starter: '5 posts',
  basic: 'Basic',
  premium: 'Premium',
};

/** Order of the levels: free < starter < basic < premium. */
export const PLAN_RANK: Readonly<Record<PlanCode, number>> = {
  free: 0,
  starter: 1,
  basic: 2,
  premium: 3,
};

/** What a package allows. Every value is admin-editable per package (A-09). */
export interface PackageLimits {
  /**
   * Live offer posts at the same time (S-05): published and not yet ended,
   * 1 to 3 photos each. Drafts, paused, ended and removed offers don't count.
   */
  maxOffers: number;
  /** Coupons switched on and not expired at the same time (S-05). */
  maxCoupons: number;
  /** Offer banners in the area feed. */
  maxBanners: number;
  /** Staff logins besides the owner (S-18). */
  maxStaff: number;
  /** Live shop videos (S-20). */
  maxShopVideos: number;
  /** Appointment queues: doctors, chairs, bays (0 without Appointments). */
  maxAppointmentQueues: number;
  /** ×boost in the feed score and banners first (PRD §10). */
  priorityRanking: boolean;
  /** Followers are told about new offers and coupons (S-10). */
  notifyFollowers: boolean;
  /** All insight charts; otherwise visitors and followers only (S-14). */
  allInsights: boolean;
  /**
   * Store items in the product list, each with an optional photo (S-06); only
   * packages with Delivery list items (0 without). The admin setting
   * `maxItemsPerShop` stays the ceiling for every package.
   */
  maxItems: number;
  /**
   * Orders a shop can take each India month (rule 6); only packages with
   * Delivery (0 without). Rejected and cancelled orders don't count.
   */
  maxOrdersMonthly: number;
  /** A "Premium" label on the shop's offer posts in the feeds and offer pages. */
  premiumBadge: boolean;
}

/** Free: a listing only. Also the fallback when a package row is missing. */
export const FREE_PACKAGE_LIMITS: Readonly<PackageLimits> = {
  maxOffers: 0,
  maxCoupons: 0,
  maxBanners: 0,
  maxStaff: 0,
  maxShopVideos: 0,
  maxAppointmentQueues: 0,
  priorityRanking: false,
  notifyFollowers: false,
  allInsights: false,
  maxItems: 0,
  maxOrdersMonthly: 0,
  premiumBadge: false,
};

/** Offers need a paid package (PRD §4): the Free level never posts offers. */
export function planAllowsOffers(code: PlanCode): boolean {
  return code !== 'free';
}

/** Delivery is paid for and not expired (billing sets `deliveryAddonUntil`). */
export function deliveryAddonActive(
  shop: { deliveryAddonUntil: Date | string | null },
  now: Date = new Date(),
): boolean {
  return shop.deliveryAddonUntil != null && new Date(shop.deliveryAddonUntil) > now;
}

/**
 * Orders are home delivery only, and only for a shop whose package includes
 * Delivery. A shop takes orders while Delivery is paid for and the owner has
 * delivery switched on. Store items are only for these shops (S-06); other
 * shops publish offers and coupons only, and items they added earlier are
 * kept but hidden and read-only. `reason` says what is missing: addon = choose
 * a package with Delivery, delivery_off = switch delivery on in the settings.
 */
export function ordersAccess(
  shop: { deliveryAddonUntil: Date | string | null; deliveryEnabled: boolean },
  now: Date = new Date(),
): { takesOrders: boolean; reason: 'addon' | 'delivery_off' | null } {
  if (!deliveryAddonActive(shop, now)) return { takesOrders: false, reason: 'addon' };
  if (!shop.deliveryEnabled) return { takesOrders: false, reason: 'delivery_off' };
  return { takesOrders: true, reason: null };
}

export function shopTakesOrders(
  shop: { deliveryAddonUntil: Date | string | null; deliveryEnabled: boolean },
  now: Date = new Date(),
): boolean {
  return ordersAccess(shop, now).takesOrders;
}
