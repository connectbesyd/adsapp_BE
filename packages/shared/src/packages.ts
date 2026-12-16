import { z } from 'zod';
import {
  FREE_PACKAGE_LIMITS,
  PLAN_CODES,
  PLAN_LEVEL_NAMES,
  PLAN_RANK,
  type PackageLimits,
  type PlanCode,
} from './plans.js';

/** The most appointment queues any package can allow (A-09 editor cap). */
export const APPOINTMENT_QUEUE_HARD_MAX = 20;

/**
 * Extra appointment queues (decided 14 Dec 2026): a package with Appointments
 * includes its `maxAppointmentQueues`; the owner can add queues in packs of
 * `QUEUE_PACK_SIZE` at the `queuePackPriceMonthly` setting each, paid monthly
 * with the package (one subscription, one price). At most `QUEUE_PACKS_MAX`
 * packs, and never past `APPOINTMENT_QUEUE_HARD_MAX` queues in all.
 */
export const QUEUE_PACK_SIZE = 5;
export const QUEUE_PACKS_MAX = 3;

/** How many +5 packs can be bought with this package (0 without Appointments). */
export function queuePacksAllowed(p: {
  includesAppointments: boolean;
  maxAppointmentQueues: number;
}): number {
  if (!p.includesAppointments) return 0;
  const room = Math.max(0, APPOINTMENT_QUEUE_HARD_MAX - p.maxAppointmentQueues);
  return Math.min(QUEUE_PACKS_MAX, Math.floor(room / QUEUE_PACK_SIZE));
}

/** Queues a shop may run: the package's plus its packs, at most the hard max. */
export function queueLimitWithPacks(
  p: { includesAppointments: boolean; maxAppointmentQueues: number },
  packs: number,
): number {
  if (!p.includesAppointments) return p.maxAppointmentQueues;
  return Math.min(
    APPOINTMENT_QUEUE_HARD_MAX,
    p.maxAppointmentQueues + Math.max(0, packs) * QUEUE_PACK_SIZE,
  );
}

/** Monthly price excl. GST (paise) of a package with `packs` extra queue packs. */
export function packagePriceWithPacks(packagePrice: number, packs: number, packPrice: number): number {
  return packagePrice + Math.max(0, packs) * packPrice;
}

/** The most store items any package can allow; also the `maxItemsPerShop` setting's cap. */
export const ITEMS_HARD_MAX = 10_000;

/**
 * Packages: what a shop buys (S-04). A shop has exactly one package, paid as
 * one monthly Razorpay subscription at the package's fixed price. A package
 * is a plan level (Free, 5 posts, Basic, Premium) plus what it includes:
 * Appointments (the token system) and/or Delivery (orders). There are no
 * separate add-ons to buy.
 *
 * **Every limit, flag and the price is set per package by the super admin
 * (A-09)**: posts, coupons, banners, staff logins, shop videos, priority
 * ranking, follower notifications, all insights. The defaults below seed the
 * `packages` table; at runtime the table wins.
 *
 * Billing derives four things on the shop from the package being paid for:
 * `packageId` (whose limits apply), `planCode` (the level), `deliveryAddonUntil`
 * (when it includes Delivery) and `appointmentsUntil` (when it includes
 * Appointments).
 *
 * Prices are per month excl. GST, in paise; a package with price 0 (other
 * than Free) can't be bought yet.
 */

export const packageCodeSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_]{1,39}$/, 'Unknown package');

export interface PackageDefault extends PackageLimits {
  code: string;
  name: string;
  planCode: PlanCode;
  includesAppointments: boolean;
  includesDelivery: boolean;
  sortOrder: number;
  /** WhatsApp order alerts included each India month (S-25). */
  whatsappCreditsMonthly: number;
  /** On sale (shown on the upgrade screen); the super admin can switch it. */
  isActive: boolean;
}

/** Default WhatsApp alerts a month in packages with Delivery (super admin changes it). */
export const DEFAULT_WHATSAPP_CREDITS_MONTHLY = 100;

/** Shared by every level's limits: set per package below. */
const NOT_SET = {
  maxAppointmentQueues: 0,
  maxItems: 0,
  maxOrdersMonthly: 0,
} as const;

const STARTER: PackageLimits = {
  maxOffers: 5,
  maxCoupons: 0,
  maxBanners: 0,
  maxStaff: 0,
  maxShopVideos: 1,
  priorityRanking: false,
  notifyFollowers: true,
  allInsights: false,
  premiumBadge: false,
  ...NOT_SET,
};
const BASIC: PackageLimits = {
  maxOffers: 15,
  maxCoupons: 10,
  maxBanners: 0,
  maxStaff: 1,
  maxShopVideos: 3,
  priorityRanking: false,
  notifyFollowers: true,
  allInsights: true,
  premiumBadge: false,
  ...NOT_SET,
};
const PREMIUM: PackageLimits = {
  maxOffers: 30,
  maxCoupons: 30,
  maxBanners: 3,
  maxStaff: 3,
  maxShopVideos: 10,
  priorityRanking: true,
  notifyFollowers: true,
  allInsights: true,
  premiumBadge: true,
  ...NOT_SET,
};

type Row = Omit<
  PackageDefault,
  'whatsappCreditsMonthly' | 'maxAppointmentQueues' | 'maxItems' | 'maxOrdersMonthly'
>;

function row(
  planCode: Exclude<PlanCode, 'free'>,
  includesAppointments: boolean,
  includesDelivery: boolean,
  sortOrder: number,
): Row {
  const level = { starter: STARTER, basic: BASIC, premium: PREMIUM }[planCode];
  const parts = [
    PLAN_LEVEL_NAMES[planCode],
    ...(includesAppointments ? ['Appointments'] : []),
    ...(includesDelivery ? ['Delivery'] : []),
  ];
  const code = [
    planCode,
    ...(includesAppointments ? ['appointments'] : []),
    ...(includesDelivery ? ['delivery'] : []),
  ].join('_');
  return {
    code,
    name: parts.join(' + '),
    planCode,
    includesAppointments,
    includesDelivery,
    sortOrder,
    // The 5-post level is no longer sold (13 Dec 2026); its rows stay for shops already on it.
    isActive: planCode !== 'starter',
    ...level,
    // Delivery shops get 3 staff logins (delivery and counter staff); 5 posts gets 1 with Appointments.
    maxStaff:
      planCode === 'starter'
        ? includesAppointments
          ? 1
          : 0
        : includesDelivery
          ? Math.max(level.maxStaff, 3)
          : level.maxStaff,
  };
}

/**
 * The packages (seeded), from the company's package table (13 Dec 2026, which
 * replaced the 3 Dec one): Free; Basic and Premium, each alone, + Appointments,
 * + Delivery, + Appointments + Delivery. Basic 15 posts and 10 coupons, Premium
 * 30 posts, 30 coupons, 3 banners, 3 staff, priority ranking and the Premium
 * label; Delivery packages list 50 (Basic) or 100 (Premium) items and take
 * 1,000 or 2,000 orders a month, with 3 staff. The 5-post packages are kept
 * but off sale.
 */
const PACKAGE_ROWS: readonly Row[] = [
  {
    code: 'free',
    name: 'Free',
    planCode: 'free',
    includesAppointments: false,
    includesDelivery: false,
    sortOrder: 0,
    isActive: true,
    ...FREE_PACKAGE_LIMITS,
  },
  row('starter', true, false, 5),
  row('starter', false, true, 6),
  row('starter', true, true, 7),
  row('basic', false, false, 10),
  row('basic', true, false, 11),
  row('basic', false, true, 12),
  row('basic', true, true, 13),
  row('premium', false, false, 20),
  row('premium', true, false, 21),
  row('premium', false, true, 22),
  row('premium', true, true, 23),
];

/**
 * Default appointment queues (doctors, chairs, bays) per level, in packages
 * with Appointments (14 Dec 2026: Basic 5, Premium 20; more in +5 packs).
 */
export const DEFAULT_APPOINTMENT_QUEUES: Readonly<Record<PlanCode, number>> = {
  free: 0,
  starter: 1,
  basic: 5,
  premium: 20,
};

/** Default store items and orders a month per level, in packages with Delivery. */
export const DEFAULT_DELIVERY_LIMITS: Readonly<
  Record<PlanCode, { maxItems: number; maxOrdersMonthly: number }>
> = {
  free: { maxItems: 0, maxOrdersMonthly: 0 },
  starter: { maxItems: 50, maxOrdersMonthly: 1_000 },
  basic: { maxItems: 50, maxOrdersMonthly: 1_000 },
  premium: { maxItems: 100, maxOrdersMonthly: 2_000 },
};

export const PACKAGE_DEFAULTS: readonly PackageDefault[] = PACKAGE_ROWS.map((p) => ({
  ...p,
  whatsappCreditsMonthly: p.includesDelivery ? DEFAULT_WHATSAPP_CREDITS_MONTHLY : 0,
  maxAppointmentQueues: p.includesAppointments ? DEFAULT_APPOINTMENT_QUEUES[p.planCode] : 0,
  ...(p.includesDelivery
    ? DEFAULT_DELIVERY_LIMITS[p.planCode]
    : { maxItems: 0, maxOrdersMonthly: 0 }),
}));

/**
 * Order of packages, used when two paid periods overlap (the higher wins) and
 * to tell an upgrade from a downgrade: the level first, then what is included.
 * Free < 5 posts + … < Basic < Basic + Appointments < … < Premium + Appointments + Delivery.
 */
export function packageRank(p: {
  planCode: PlanCode;
  includesAppointments: boolean;
  includesDelivery: boolean;
}): number {
  return (
    PLAN_RANK[p.planCode] * 4 + (p.includesAppointments ? 1 : 0) + (p.includesDelivery ? 2 : 0)
  );
}

const planCodeEnum = z.enum(PLAN_CODES);
const count = z.number().int();

/** What a package allows (all admin-editable). */
export const packageLimitsSchema = z.object({
  /** Live offer posts at a time (drafts and paused offers don't count). */
  maxOffers: count,
  maxCoupons: count,
  maxBanners: count,
  /** Staff logins besides the owner. */
  maxStaff: count,
  /** Live shop videos (S-20). */
  maxShopVideos: count,
  /** Appointment queues: doctors, chairs, bays (0 without Appointments). */
  maxAppointmentQueues: count,
  priorityRanking: z.boolean(),
  notifyFollowers: z.boolean(),
  allInsights: z.boolean(),
  /** Store items with photos (S-06); 0 without Delivery. */
  maxItems: count,
  /** Orders a month (India month); 0 without Delivery. */
  maxOrdersMonthly: count,
  /** "Premium" label on the shop's offer posts. */
  premiumBadge: z.boolean(),
});

/** A package on the upgrade screen (GET /plans), with everything it allows. */
export const publicPackageSchema = packageLimitsSchema.extend({
  code: z.string(),
  name: z.string(),
  /** The plan level, for grouping and upgrade order. */
  planCode: planCodeEnum,
  includesAppointments: z.boolean(),
  includesDelivery: z.boolean(),
  /** Per month, excl. GST (paise). */
  priceMonthly: z.number().int(),
  /** Per month incl. GST: what the shop pays. */
  priceWithGst: z.number().int(),
  /** False for Free and for packages without a price yet. */
  buyable: z.boolean(),
  /** WhatsApp order alerts included each month (S-25). */
  whatsappCreditsMonthly: z.number().int(),
});
export type PublicPackage = z.infer<typeof publicPackageSchema>;

export const adminPackageSchema = publicPackageSchema.extend({
  id: z.string(),
  /** Off = hidden from the upgrade screen and can't be bought. */
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  /** Razorpay plan for new subscriptions; a price change makes a new one. */
  razorpayPlanId: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
export type AdminPackage = z.infer<typeof adminPackageSchema>;

const limit = z.number().int().min(0).max(10_000);

/**
 * PATCH /admin/packages/:code (super admin): price, limits and flags. A new
 * price applies to new subscriptions; shops already paying keep theirs until
 * they switch. Lowering a limit never deletes anything: extra live offers,
 * coupons and banners stay, only new ones are blocked; staff over the limit
 * are paused, not deleted. Free stays at ₹0, on sale, with no offers,
 * coupons or banners.
 */
export const updatePackageSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    priceMonthly: z.number().int().nonnegative().max(100_000_000),
    maxOffers: limit,
    maxCoupons: limit,
    maxBanners: limit,
    maxStaff: z.number().int().min(0).max(20),
    maxShopVideos: limit,
    /** Appointment queues (doctors, chairs, bays); only for packages with Appointments. */
    maxAppointmentQueues: z.number().int().min(0).max(APPOINTMENT_QUEUE_HARD_MAX),
    /** WhatsApp order alerts a month (S-25); only for packages with Delivery. */
    whatsappCreditsMonthly: z.number().int().min(0).max(100_000),
    /** Store items (S-06); only for packages with Delivery, at most the platform ceiling. */
    maxItems: z.number().int().min(0).max(ITEMS_HARD_MAX),
    /** Orders a month; only for packages with Delivery. */
    maxOrdersMonthly: z.number().int().min(0).max(1_000_000),
    premiumBadge: z.boolean(),
    priorityRanking: z.boolean(),
    notifyFollowers: z.boolean(),
    allInsights: z.boolean(),
    isActive: z.boolean(),
    sortOrder: z.number().int().min(0).max(100),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, { message: 'Nothing to change' });
export type UpdatePackageInput = z.input<typeof updatePackageSchema>;

/** When a feature from the package is on (billing sets the date). */
export const packageFeatureSchema = z.object({
  active: z.boolean(),
  activeUntil: z.iso.datetime().nullable(),
});
export type PackageFeature = z.infer<typeof packageFeatureSchema>;
