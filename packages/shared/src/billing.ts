import { z } from 'zod';
import {
  adminPackageSchema,
  packageCodeSchema,
  packageFeatureSchema,
  publicPackageSchema,
  QUEUE_PACKS_MAX,
} from './packages.js';
import { PLAN_CODES } from './plans.js';

/**
 * Plans, subscriptions and payments (S-04, A-06, A-07, A-09).
 *
 * Prices in the Plan table are per month **excluding GST**; shops pay the
 * price plus 18% GST through a Razorpay subscription that renews every month.
 * A shop buys one package (packages.ts): a plan level plus Appointments and/or
 * Delivery, at one fixed monthly price.
 * All amounts are integer paise.
 */

export const GST_PERCENT = 18;

/** Price incl. GST, rounded to the paisa. */
export function withGst(paise: number): number {
  return Math.round((paise * (100 + GST_PERCENT)) / 100);
}

/** The GST part of an amount that includes GST. */
export function gstIncluded(totalPaise: number): number {
  return totalPaise - Math.round((totalPaise * 100) / (100 + GST_PERCENT));
}

/** Defaults for the admin-editable settings (A-09). */
export const PLATFORM_SETTING_DEFAULTS = {
  /** Days a shop keeps its plan after a failed renewal (S-04). */
  graceDays: 3,
  /** Follower notifications a shop can send per day (S-10). */
  followerNotifyDailyCap: 3,
  /** Feed ranking (U-34, PRD §10): the score halves at this distance (km). */
  feedDistanceKm: 5,
  /** Feed ranking: the score halves after this many days. */
  feedFreshnessDays: 7,
  /** Feed ranking: score multiplier for offers of plans with priority ranking (Premium). */
  feedPremiumBoost: 1.5,
  /** One event post (U-31), excl. GST (paise). 0 until the company sets it; events can't be paid for until then. */
  eventPrice: 0,
  /** An event must end at most this many days after it is posted (U-31). */
  eventMaxDays: 30,

  // Creator programme (CR-18). Each stage has a switch, off until it is ready.
  /** Stage 1: applications, creator-only reels, the dashboard. */
  creatorsEnabled: false,
  /** Stage 2: sign-up codes, coins, Popular reels by points. */
  creatorCodesEnabled: false,
  /** Stage 3: reel requests from shops. */
  reelRequestsEnabled: false,
  creatorMinSubscribers: 1000,
  /** Days after a rejection before applying again. */
  creatorReapplyDays: 30,
  /** Coins for a new user who joins with a creator code. */
  coinsPerSignup: 10,
  /** What one coin is worth, paise (10 coins = ₹1). */
  coinValuePaise: 10,
  /** Days after sign-up a code can still be entered. */
  codeSignupWindowDays: 7,
  /** Points = code sign-ups credited in this many days. */
  pointsWindowDays: 30,
  /** Reel ranking: the score halves at this distance (km) and after this many days. */
  reelDistanceKm: 5,
  reelFreshnessDays: 7,
  /** Reels of one creator in each page of 20 (Popular). */
  reelsPerCreatorPerPage: 2,
  reelRequestMaxOpen: 3,
  reelRequestMaxDays: 30,
  /** Screenshots of decided applications are deleted after this many days. */
  screenshotRetentionDays: 30,

  // Places (pincodes with live shops) and area banners.
  /** A place is listed near users once it has this many live shops. */
  placeMinShops: 10,
  /** Area banners show to users whose search circle comes within this distance (km) of the shop. */
  bannerReachKm: 10,

  // Store items (S-06).
  /**
   * Items one shop can have, hidden ones too (audit LIM-15). Lowering it
   * keeps a shop's items; it just can't add more until it is under the limit.
   */
  maxItemsPerShop: 2000,

  // Offer posts (decided 14 Dec 2026).
  /** The longest an offer or coupon post can run, from its start. */
  offerMaxDays: 90,
  /** Days after a post ends before its photos and details are deleted (Insights keeps the numbers). */
  offerPurgeDays: 7,

  // Extra appointment queues (decided 14 Dec 2026).
  /** Monthly price excl. GST (paise) of each +5 queues; 0 = not on sale. */
  queuePackPriceMonthly: 0,
} as const;

const paise = z.number().int().nonnegative().max(100_000_000);

export const platformSettingsSchema = z.object({
  graceDays: z.number().int().min(0).max(30),
  followerNotifyDailyCap: z.number().int().min(1).max(50),
  feedDistanceKm: z.number().min(0.5).max(30),
  feedFreshnessDays: z.number().min(0.5).max(90),
  feedPremiumBoost: z.number().min(1).max(5),
  eventPrice: paise,
  eventMaxDays: z.number().int().min(1).max(90),
  creatorsEnabled: z.boolean(),
  creatorCodesEnabled: z.boolean(),
  reelRequestsEnabled: z.boolean(),
  creatorMinSubscribers: z.number().int().min(0).max(10_000_000),
  creatorReapplyDays: z.number().int().min(0).max(365),
  coinsPerSignup: z.number().int().min(0).max(10_000),
  coinValuePaise: z.number().int().min(0).max(10_000),
  codeSignupWindowDays: z.number().int().min(0).max(90),
  pointsWindowDays: z.number().int().min(1).max(365),
  reelDistanceKm: z.number().min(0.5).max(30),
  reelFreshnessDays: z.number().min(0.5).max(90),
  reelsPerCreatorPerPage: z.number().int().min(1).max(20),
  reelRequestMaxOpen: z.number().int().min(1).max(20),
  reelRequestMaxDays: z.number().int().min(1).max(90),
  screenshotRetentionDays: z.number().int().min(1).max(365),
  placeMinShops: z.number().int().min(1).max(1000),
  bannerReachKm: z.number().min(1).max(30),
  /** At most 10,000: lists are paged, but counting and the shop page slow down past that. */
  maxItemsPerShop: z.number().int().min(1).max(10_000),
  offerMaxDays: z.number().int().min(1).max(366),
  offerPurgeDays: z.number().int().min(0).max(90),
  queuePackPriceMonthly: paise,
});
export type PlatformSettings = z.infer<typeof platformSettingsSchema>;

/** PATCH /admin/settings (super admin). */
export const updatePlatformSettingsSchema = platformSettingsSchema
  .partial()
  .refine((s) => Object.keys(s).length > 0, { message: 'Nothing to change' });
export type UpdatePlatformSettingsInput = z.input<typeof updatePlatformSettingsSchema>;

const planCodeEnum = z.enum(PLAN_CODES);

/**
 * A plan level (GET /plans): Free, 5 posts (Starter), Basic, Premium. Levels
 * only order and group the packages; every limit and the price are on the
 * package (A-09).
 */
export const publicPlanSchema = z.object({
  code: planCodeEnum,
  name: z.string(),
});
export type PublicPlan = z.infer<typeof publicPlanSchema>;

export const planListSchema = z.object({
  /** Plan levels, lowest first (for grouping the packages). */
  plans: z.array(publicPlanSchema),
  /** What can be bought: each a level plus what it includes, at a fixed price. */
  packages: z.array(publicPackageSchema),
  gstPercent: z.number(),
  /**
   * Extra appointment queues: packs of `size`, `priceMonthly` (excl. GST) each,
   * at most `queuePacksAllowed(package)` (0 when the price is 0: not on sale).
   */
  queuePack: z.object({
    size: z.number().int(),
    priceMonthly: z.number().int(),
    maxPacks: z.number().int(),
  }),
  /** False until Razorpay is set up: show "contact support to upgrade" instead of Pay. */
  paymentsEnabled: z.boolean(),
});
export type PlanList = z.infer<typeof planListSchema>;

export const SubscriptionStatus = {
  /** Created, waiting for the first payment (checkout not finished). */
  PENDING: 'pending',
  ACTIVE: 'active',
  /** A renewal payment failed; the plan stays until `graceUntil`. */
  PAST_DUE: 'past_due',
  CANCELLED: 'cancelled',
  EXPIRED: 'expired',
} as const;
export type SubscriptionStatus = (typeof SubscriptionStatus)[keyof typeof SubscriptionStatus];

export const subscriptionSummarySchema = z.object({
  id: z.string(),
  kind: z.enum(['plan']),
  /** Always set for rows made here (the column is nullable). */
  planCode: planCodeEnum.nullable(),
  /** The package bought; null for plan rows made before packages. */
  packageCode: z.string().nullable(),
  packageName: z.string().nullable(),
  status: z.enum(SubscriptionStatus),
  /** Per month incl. GST (the package and its extra queue packs). */
  amount: z.number().int(),
  /** Extra appointment queue packs (+5 each) bought with it. */
  queuePacks: z.number().int(),
  currentPeriodStart: z.iso.datetime().nullable(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  /** After a failed renewal: the plan stays until then. */
  graceUntil: z.iso.datetime().nullable(),
  /** Cancelled: runs to currentPeriodEnd, then ends. */
  cancelAtPeriodEnd: z.boolean(),
  /** Given by Adsapp support instead of paid through Razorpay (no auto-renewal). */
  manual: z.boolean(),
  /** A package bought to start later (pending): when it starts. Null otherwise. */
  startsAt: z.iso.datetime().nullable(),
});
export type SubscriptionSummary = z.infer<typeof subscriptionSummarySchema>;

const usage = z.object({ used: z.number().int(), limit: z.number().int() });

/** GET /shop/billing: the "Plan & billing" screen. */
export const billingOverviewSchema = z.object({
  /** The plan level of the package. */
  plan: publicPlanSchema,
  /** The package the shop is on (Free when nothing is paid), with its limits. */
  package: publicPackageSchema,
  /** The subscription giving the current package; null on Free. */
  subscription: subscriptionSummarySchema.nullable(),
  /**
   * A package bought to start later: a downgrade starts when the paid month
   * ends, and so does buying again the package that is set to end ("Resume").
   * POST /shop/billing/cancel stops it too. Null when none.
   */
  scheduled: subscriptionSummarySchema.nullable(),
  /** Orders: on while the package includes Delivery. */
  delivery: packageFeatureSchema,
  /** The token system: on while the package includes Appointments. */
  appointments: packageFeatureSchema,
  /** Extra appointment queue packs (+5 each) the shop is paying for now. */
  queuePacks: z.number().int(),
  usage: z.object({
    offers: usage,
    coupons: usage,
    banners: usage,
    staff: usage,
    /** Store items against the package's `maxItems` (0 without Delivery). */
    items: usage,
    /** Orders this India month against `maxOrdersMonthly` (rejected and cancelled don't count). */
    orders: usage,
  }),
  paymentsEnabled: z.boolean(),
});
export type BillingOverview = z.infer<typeof billingOverviewSchema>;

/** POST /shop/billing/subscribe: start (or switch to) a paid package. */
export const subscribeSchema = z.object({
  package: packageCodeSchema,
  /** Extra appointment queues in packs of QUEUE_PACK_SIZE (only with Appointments). */
  queuePacks: z.number().int().min(0).max(QUEUE_PACKS_MAX).default(0),
});
export type SubscribeInput = z.input<typeof subscribeSchema>;

/** Open Razorpay Checkout with these (subscription_id + key). */
export const checkoutSchema = z.object({
  /** Our subscription id; the payment is confirmed with POST /shop/billing/verify. */
  subscriptionId: z.string(),
  /** Pass as `subscription_id` to Razorpay Checkout. */
  razorpaySubscriptionId: z.string(),
  /** Razorpay key id (public) for Checkout. */
  keyId: z.string(),
  /** Each month, incl. GST (paise). */
  amount: z.number().int(),
  description: z.string(),
  /** Razorpay's hosted payment page, if Checkout can't open. */
  shortUrl: z.string().nullable(),
});
export type Checkout = z.infer<typeof checkoutSchema>;

/** The three values Razorpay Checkout returns after a successful payment. */
export const verifyPaymentSchema = z.object({
  razorpayPaymentId: z.string().trim().min(1).max(64),
  razorpaySubscriptionId: z.string().trim().min(1).max(64),
  razorpaySignature: z.string().trim().min(1).max(256),
});
export type VerifyPaymentInput = z.input<typeof verifyPaymentSchema>;

export const PaymentStatus = {
  CREATED: 'created',
  PAID: 'paid',
  FAILED: 'failed',
  REFUNDED: 'refunded',
  PARTIALLY_REFUNDED: 'partially_refunded',
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];

/** `event`: a paid event post (U-31), paid by its poster, not a shop. `whatsapp_recharge`: credits (S-25). */
const paymentPurpose = z.enum([
  'subscription',
  'banner',
  'event',
  /** A pack of WhatsApp alert credits (S-25). */
  'whatsapp_recharge',
]);

/** A payment on the shop's billing screen, with its GST invoice. */
export const shopPaymentSchema = z.object({
  id: z.string(),
  purpose: paymentPurpose,
  /** e.g. "Premium plan" or "Delivery add-on". */
  description: z.string(),
  status: z.enum(PaymentStatus),
  /** Incl. GST. */
  amount: z.number().int(),
  gstAmount: z.number().int(),
  refundedAmount: z.number().int(),
  method: z.string().nullable(),
  /** GET /shop/billing/payments/:id/invoice once paid. */
  invoiceNumber: z.string().nullable(),
  periodStart: z.iso.datetime().nullable(),
  periodEnd: z.iso.datetime().nullable(),
  failureReason: z.string().nullable(),
  paidAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type ShopPayment = z.infer<typeof shopPaymentSchema>;

export const shopPaymentListSchema = z.object({ payments: z.array(shopPaymentSchema) });
export type ShopPaymentList = z.infer<typeof shopPaymentListSchema>;

// ─── Admin: plans and limits (A-09) ─────────────────────────────────

export const adminPlanSchema = publicPlanSchema.extend({
  id: z.string(),
  sortOrder: z.number().int(),
  updatedAt: z.iso.datetime(),
});
export type AdminPlan = z.infer<typeof adminPlanSchema>;

export const adminPlanListSchema = z.object({
  /** Plan levels: only their names can change. */
  plans: z.array(adminPlanSchema),
  /** Packages with prices, limits and flags: all editable by the super admin. */
  packages: z.array(adminPackageSchema),
  settings: platformSettingsSchema,
});
export type AdminPlanList = z.infer<typeof adminPlanListSchema>;

/** PATCH /admin/plans/:code (super admin): a level's display name. */
export const updatePlanSchema = z
  .object({ name: z.string().trim().min(1).max(40) })
  .partial()
  .refine((p) => Object.keys(p).length > 0, { message: 'Nothing to change' });
export type UpdatePlanInput = z.input<typeof updatePlanSchema>;

// ─── Admin: subscriptions (A-06) and payments (A-07) ────────────────

const cursorLimit = {
  /** `nextCursor` of the previous page. */
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
};

export const adminSubscriptionQuerySchema = z.object({
  /** expiring = renews or ends in the next 7 days; payment_failed = past due. */
  view: z.enum(['all', 'expiring', 'payment_failed']).default('all'),
  status: z.enum(SubscriptionStatus).optional(),
  kind: z.enum(['plan']).optional(),
  shopId: z.uuid().optional(),
  ...cursorLimit,
});
export type AdminSubscriptionQuery = z.input<typeof adminSubscriptionQuerySchema>;

const shopRef = z.object({ id: z.string(), name: z.string(), slug: z.string() });

export const adminSubscriptionSchema = subscriptionSummarySchema.extend({
  shop: shopRef,
  razorpaySubscriptionId: z.string().nullable(),
  /** Ended here, but Razorpay hasn't confirmed the cancel yet (the worker retries). */
  remoteCancelPending: z.boolean(),
  activatedAt: z.iso.datetime().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type AdminSubscription = z.infer<typeof adminSubscriptionSchema>;

export const adminSubscriptionPageSchema = z.object({
  subscriptions: z.array(adminSubscriptionSchema),
  nextCursor: z.string().nullable(),
});
export type AdminSubscriptionPage = z.infer<typeof adminSubscriptionPageSchema>;

/**
 * Super admin: give a package without Razorpay, e.g. while KYC is pending
 * (PRD §15) or as a goodwill period. No auto-renewal.
 */
export const grantSubscriptionSchema = z.object({
  shopId: z.uuid(),
  /** Any package except Free. */
  package: packageCodeSchema,
  days: z.number().int().min(1).max(366),
  reason: z.string().trim().min(3).max(300),
});
export type GrantSubscriptionInput = z.input<typeof grantSubscriptionSchema>;

export const extendSubscriptionSchema = z.object({
  days: z.number().int().min(1).max(90),
  reason: z.string().trim().min(3).max(300),
});
export type ExtendSubscriptionInput = z.input<typeof extendSubscriptionSchema>;

export const adminCancelSubscriptionSchema = z.object({
  /** false = ends now; true = runs to the end of the paid month. */
  atPeriodEnd: z.boolean().default(false),
  reason: z.string().trim().min(3).max(300),
});
export type AdminCancelSubscriptionInput = z.input<typeof adminCancelSubscriptionSchema>;

export const adminPaymentQuerySchema = z.object({
  status: z.enum(PaymentStatus).optional(),
  purpose: paymentPurpose.optional(),
  shopId: z.uuid().optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  ...cursorLimit,
});
export type AdminPaymentQuery = z.input<typeof adminPaymentQuerySchema>;

export const adminPaymentSchema = shopPaymentSchema.extend({
  /** Null for event payments, which a person pays (see `payer`). */
  shop: shopRef.nullable(),
  /** Who paid an event post (U-31); null for shop payments. */
  payer: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  /** The event paid for; null for shop payments or once the poster deleted it. */
  eventId: z.string().nullable(),
  subscriptionId: z.string().nullable(),
  razorpayPaymentId: z.string().nullable(),
  refundedAt: z.iso.datetime().nullable(),
});
export type AdminPayment = z.infer<typeof adminPaymentSchema>;

export const adminPaymentPageSchema = z.object({
  payments: z.array(adminPaymentSchema),
  nextCursor: z.string().nullable(),
});
export type AdminPaymentPage = z.infer<typeof adminPaymentPageSchema>;

export const refundSchema = z.object({
  /** Paise; leave out for the whole remaining amount. */
  amount: z.number().int().positive().optional(),
  reason: z.string().trim().min(3).max(300),
});
export type RefundInput = z.input<typeof refundSchema>;

/**
 * Money actions are the super admin's (PRD §3). When an admin or manager asks
 * for one, it becomes an approval request instead (A-15): `status: requested`.
 */
export const adminActionResultSchema = z.object({
  status: z.enum(['done', 'requested']),
  /** The approval request created for the super admin (status = requested). */
  approvalId: z.string().nullable(),
});
export type AdminActionResult = z.infer<typeof adminActionResultSchema>;

// ─── Admin: revenue reports (A-08) ──────────────────────────────────

export const revenueQuerySchema = z
  .object({
    groupBy: z.enum(['day', 'month', 'plan', 'district', 'state']).default('day'),
    /** Inclusive dates, YYYY-MM-DD (India time). Default: this month. */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '"from" must be before "to"',
    path: ['from'],
  });
export type RevenueQuery = z.input<typeof revenueQuerySchema>;

const revenueFigures = {
  payments: z.number().int(),
  /** Paid amounts incl. GST. */
  gross: z.number().int(),
  gst: z.number().int(),
  refunded: z.number().int(),
  /** gross − refunded. */
  net: z.number().int(),
};

export const revenueReportSchema = z.object({
  groupBy: z.enum(['day', 'month', 'plan', 'district', 'state']),
  from: z.iso.date(),
  to: z.iso.date(),
  rows: z.array(z.object({ key: z.string(), label: z.string(), ...revenueFigures })),
  totals: z.object(revenueFigures),
});
export type RevenueReport = z.infer<typeof revenueReportSchema>;
