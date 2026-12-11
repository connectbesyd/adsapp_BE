import { z } from 'zod';
import {
  FREE_PACKAGE_LIMITS,
  PLAN_CODES,
  PLAN_RANK,
  type PackageLimits,
  type PlanCode,
} from './plans.js';

/** The most appointment queues any package can allow (A-09 editor cap). */
export const APPOINTMENT_QUEUE_HARD_MAX = 20;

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
}

/** Default WhatsApp alerts a month in packages with Delivery (super admin changes it). */
export const DEFAULT_WHATSAPP_CREDITS_MONTHLY = 100;

const STARTER: PackageLimits = {
  maxOffers: 5,
  maxCoupons: 0,
  maxBanners: 0,
  maxStaff: 0,
  maxShopVideos: 1,
  maxAppointmentQueues: 0, // set per package below
  priorityRanking: false,
  notifyFollowers: true,
  allInsights: false,
};
const BASIC: PackageLimits = {
  maxOffers: 10,
  maxCoupons: 3,
  maxBanners: 0,
  maxStaff: 1,
  maxShopVideos: 3,
  maxAppointmentQueues: 0, // set per package below
  priorityRanking: false,
  notifyFollowers: true,
  allInsights: true,
};
const PREMIUM: PackageLimits = {
  maxOffers: 80,
  maxCoupons: 3,
  maxBanners: 3,
  maxStaff: 1,
  maxShopVideos: 10,
  maxAppointmentQueues: 0, // set per package below
  priorityRanking: true,
  notifyFollowers: true,
  allInsights: true,
};

/**
 * The packages on sale (seeded), from the company's package table (3 Dec 2026).
 * Free is the listing everyone starts on. The 5-post level is sold only with
 * Appointments and/or Delivery; it has a staff login only with Appointments.
 */
const PACKAGE_ROWS: readonly Omit<PackageDefault, 'whatsappCreditsMonthly'>[] = [
  {
    code: 'free',
    name: 'Free',
    planCode: 'free',
    includesAppointments: false,
    includesDelivery: false,
    sortOrder: 0,
    ...FREE_PACKAGE_LIMITS,
  },
  {
    code: 'starter_appointments',
    name: '5 posts + Appointments',
    planCode: 'starter',
    includesAppointments: true,
    includesDelivery: false,
    sortOrder: 5,
    ...STARTER,
    maxStaff: 1,
  },
  {
    code: 'starter_delivery',
    name: '5 posts + Delivery',
    planCode: 'starter',
    includesAppointments: false,
    includesDelivery: true,
    sortOrder: 6,
    ...STARTER,
    maxStaff: 0,
  },
  {
    code: 'starter_appointments_delivery',
    name: '5 posts + Appointments + Delivery',
    planCode: 'starter',
    includesAppointments: true,
    includesDelivery: true,
    sortOrder: 7,
    ...STARTER,
    maxStaff: 1,
  },
  {
    code: 'basic',
    name: 'Basic',
    planCode: 'basic',
    includesAppointments: false,
    includesDelivery: false,
    sortOrder: 10,
    ...BASIC,
  },
  {
    code: 'basic_appointments',
    name: 'Basic + Appointments',
    planCode: 'basic',
    includesAppointments: true,
    includesDelivery: false,
    sortOrder: 11,
    ...BASIC,
  },
  {
    code: 'basic_appointments_delivery',
    name: 'Basic + Appointments + Delivery',
    planCode: 'basic',
    includesAppointments: true,
    includesDelivery: true,
    sortOrder: 12,
    ...BASIC,
  },
  {
    code: 'premium',
    name: 'Premium',
    planCode: 'premium',
    includesAppointments: false,
    includesDelivery: false,
    sortOrder: 20,
    ...PREMIUM,
  },
  {
    code: 'premium_appointments',
    name: 'Premium + Appointments',
    planCode: 'premium',
    includesAppointments: true,
    includesDelivery: false,
    sortOrder: 21,
    ...PREMIUM,
  },
  {
    code: 'premium_appointments_delivery',
    name: 'Premium + Appointments + Delivery',
    planCode: 'premium',
    includesAppointments: true,
    includesDelivery: true,
    sortOrder: 22,
    ...PREMIUM,
  },
];

/** Default appointment queues (doctors, chairs, bays) per level, in packages with Appointments. */
export const DEFAULT_APPOINTMENT_QUEUES: Readonly<Record<PlanCode, number>> = {
  free: 0,
  starter: 1,
  basic: 3,
  premium: 5,
};

export const PACKAGE_DEFAULTS: readonly PackageDefault[] = PACKAGE_ROWS.map((p) => ({
  ...p,
  whatsappCreditsMonthly: p.includesDelivery ? DEFAULT_WHATSAPP_CREDITS_MONTHLY : 0,
  maxAppointmentQueues: p.includesAppointments ? DEFAULT_APPOINTMENT_QUEUES[p.planCode] : 0,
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
