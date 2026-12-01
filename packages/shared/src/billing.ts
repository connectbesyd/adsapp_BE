import { z } from 'zod';
import type { PlanCode } from './plans';

/**
 * Plans, subscriptions and payments (S-04, A-06, A-07, A-09).
 *
 * Prices in the Plan table are per month **excluding GST**; shops pay the
 * price plus 18% GST through a Razorpay subscription that renews every month.
 * The Delivery add-on is its own monthly subscription, separate from the plan:
 * any plan can buy it (Free included), and cancelling one never ends the other.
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

export const PAID_PLANS = ['basic', 'premium'] as const;
export type PaidPlanCode = (typeof PAID_PLANS)[number];

/** Higher wins when two subscriptions overlap (e.g. right after a switch). */
export const PLAN_RANK: Readonly<Record<PlanCode, number>> = { free: 0, basic: 1, premium: 2 };

/** Defaults for the admin-editable settings (A-09). */
export const PLATFORM_SETTING_DEFAULTS = {
  /** Delivery add-on per month, excl. GST (paise). 0 until the company sets it. */
  deliveryAddonPrice: 0,
  /** Extra banner slot (S-17, Phase 2), excl. GST (paise). */
  bannerSlotPrice: 0,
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
} as const;

const paise = z.number().int().nonnegative().max(100_000_000);

export const platformSettingsSchema = z.object({
  deliveryAddonPrice: paise,
  bannerSlotPrice: paise,
  graceDays: z.number().int().min(0).max(30),
  followerNotifyDailyCap: z.number().int().min(1).max(50),
  feedDistanceKm: z.number().min(0.5).max(30),
  feedFreshnessDays: z.number().min(0.5).max(90),
  feedPremiumBoost: z.number().min(1).max(5),
  eventPrice: paise,
  eventMaxDays: z.number().int().min(1).max(90),
});
export type PlatformSettings = z.infer<typeof platformSettingsSchema>;

/** PATCH /admin/settings (super admin). */
export const updatePlatformSettingsSchema = platformSettingsSchema
  .partial()
  .refine((s) => Object.keys(s).length > 0, { message: 'Nothing to change' });
export type UpdatePlatformSettingsInput = z.input<typeof updatePlatformSettingsSchema>;

const planCodeEnum = z.enum(['free', 'basic', 'premium']);

/** A plan on the upgrade screen (GET /plans). */
export const publicPlanSchema = z.object({
  code: planCodeEnum,
  name: z.string(),
  /** Per month, excl. GST. */
  priceMonthly: z.number().int(),
  /** Per month incl. GST: what the shop pays. */
  priceWithGst: z.number().int(),
  /** Live offer posts at a time (drafts and paused offers don't count). */
  maxOffers: z.number().int(),
  maxCoupons: z.number().int(),
  maxBanners: z.number().int(),
  maxStaff: z.number().int(),
  deliveryAddonAllowed: z.boolean(),
  priorityRanking: z.boolean(),
  notifyFollowers: z.boolean(),
  allInsights: z.boolean(),
});
export type PublicPlan = z.infer<typeof publicPlanSchema>;

export const planListSchema = z.object({
  plans: z.array(publicPlanSchema),
  deliveryAddon: z.object({ priceMonthly: z.number().int(), priceWithGst: z.number().int() }),
  gstPercent: z.number(),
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
  kind: z.enum(['plan', 'delivery_addon']),
  /** Null for the Delivery add-on. */
  planCode: planCodeEnum.nullable(),
  status: z.enum(SubscriptionStatus),
  /** Per month incl. GST. */
  amount: z.number().int(),
  currentPeriodStart: z.iso.datetime().nullable(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  /** After a failed renewal: the plan stays until then. */
  graceUntil: z.iso.datetime().nullable(),
  /** Cancelled: runs to currentPeriodEnd, then ends. */
  cancelAtPeriodEnd: z.boolean(),
  /** Given by Adsapp support instead of paid through Razorpay (no auto-renewal). */
  manual: z.boolean(),
});
export type SubscriptionSummary = z.infer<typeof subscriptionSummarySchema>;

const usage = z.object({ used: z.number().int(), limit: z.number().int() });

/** GET /shop/billing: the "Plan & billing" screen. */
export const billingOverviewSchema = z.object({
  plan: publicPlanSchema,
  /** The subscription giving the current plan; null on Free. */
  subscription: subscriptionSummarySchema.nullable(),
  deliveryAddon: z.object({
    /** The current plan can buy it (not on Free). */
    availableOnPlan: z.boolean(),
    active: z.boolean(),
    activeUntil: z.iso.datetime().nullable(),
    subscription: subscriptionSummarySchema.nullable(),
    priceWithGst: z.number().int(),
  }),
  usage: z.object({ offers: usage, coupons: usage, staff: usage }),
  paymentsEnabled: z.boolean(),
});
export type BillingOverview = z.infer<typeof billingOverviewSchema>;

/** POST /shop/billing/subscribe: start (or switch to) a paid plan. */
export const subscribeSchema = z.object({ plan: z.enum(PAID_PLANS) });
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

/** `event`: a paid event post (U-31), paid by its poster, not a shop. */
const paymentPurpose = z.enum(['subscription', 'delivery_addon', 'banner', 'event']);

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
  isActive: z.boolean(),
  sortOrder: z.number().int(),
  /** Razorpay plan for new subscriptions; a price change makes a new one. */
  razorpayPlanId: z.string().nullable(),
  updatedAt: z.iso.datetime(),
});
export type AdminPlan = z.infer<typeof adminPlanSchema>;

export const adminPlanListSchema = z.object({
  plans: z.array(adminPlanSchema),
  settings: platformSettingsSchema,
});
export type AdminPlanList = z.infer<typeof adminPlanListSchema>;

const limit = z.number().int().min(0).max(10_000);

/**
 * PATCH /admin/plans/:code (super admin). Lowering a limit never deletes
 * anything; a new price applies to new subscriptions (paying shops keep
 * theirs until they switch). Free stays at price 0 with 0 offers, coupons
 * and banners.
 */
export const updatePlanSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    priceMonthly: paise,
    maxOffers: limit,
    maxCoupons: limit,
    maxBanners: limit,
    maxStaff: z.number().int().min(0).max(20),
    deliveryAddonAllowed: z.boolean(),
    priorityRanking: z.boolean(),
    notifyFollowers: z.boolean(),
    allInsights: z.boolean(),
    isActive: z.boolean(),
    sortOrder: z.number().int().min(0).max(100),
  })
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
  kind: z.enum(['plan', 'delivery_addon']).optional(),
  shopId: z.uuid().optional(),
  ...cursorLimit,
});
export type AdminSubscriptionQuery = z.input<typeof adminSubscriptionQuerySchema>;

const shopRef = z.object({ id: z.string(), name: z.string(), slug: z.string() });

export const adminSubscriptionSchema = subscriptionSummarySchema.extend({
  shop: shopRef,
  razorpaySubscriptionId: z.string().nullable(),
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
 * Super admin: give a plan or the Delivery add-on without Razorpay, e.g. while
 * KYC is pending (PRD §15) or as a goodwill period. No auto-renewal.
 */
export const grantSubscriptionSchema = z
  .object({
    shopId: z.uuid(),
    kind: z.enum(['plan', 'delivery_addon']),
    /** Required for kind = plan. */
    plan: z.enum(PAID_PLANS).optional(),
    days: z.number().int().min(1).max(366),
    reason: z.string().trim().min(3).max(300),
  })
  .refine((g) => g.kind !== 'plan' || g.plan !== undefined, {
    message: 'Pick the plan',
    path: ['plan'],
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
    groupBy: z.enum(['day', 'month', 'plan', 'area']).default('day'),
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
  groupBy: z.enum(['day', 'month', 'plan', 'area']),
  from: z.iso.date(),
  to: z.iso.date(),
  rows: z.array(z.object({ key: z.string(), label: z.string(), ...revenueFigures })),
  totals: z.object(revenueFigures),
});
export type RevenueReport = z.infer<typeof revenueReportSchema>;
