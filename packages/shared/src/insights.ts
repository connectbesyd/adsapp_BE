import { z } from 'zod';

/**
 * Insights (S-14, S-15). The browser reports views and taps (POST /events);
 * claims, redemptions, follows and orders are recorded by the server. A job
 * rolls everything into daily totals every 15 minutes, and the charts read
 * only those totals. Days are India calendar days.
 */

/**
 * Events the browser sends. `refId`: offer for offer_view, coupon_click and
 * share, item for item_click.
 */
export const ClientEventType = {
  /** The shop page was opened (counted once per person or device per shop per day). */
  VISIT: 'visit',
  OFFER_VIEW: 'offer_view',
  /** "Get coupon" tapped on an offer. */
  COUPON_CLICK: 'coupon_click',
  ITEM_CLICK: 'item_click',
  /** An offer was shared from its Share button (U-19); no login needed. */
  SHARE: 'share',
} as const;
export type ClientEventType = (typeof ClientEventType)[keyof typeof ClientEventType];

/** POST /events. No login needed; logged-in users are counted by account. */
export const trackEventSchema = z
  .object({
    type: z.enum(ClientEventType),
    shopId: z.uuid(),
    refId: z.uuid().nullish(),
    /**
     * A random id the web app keeps in local storage for guests, so a guest
     * counts once per day. Ignored when logged in.
     */
    deviceId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,64}$/)
      .nullish(),
  })
  .refine((e) => e.type === 'visit' || !!e.refId, {
    message: 'refId is needed for this event',
    path: ['refId'],
  });
export type TrackEventInput = z.input<typeof trackEventSchema>;

export const INSIGHT_RANGES = [7, 30, 90] as const;
export type InsightRange = (typeof INSIGHT_RANGES)[number];

export const insightsQuerySchema = z.object({
  range: z.coerce
    .number()
    .int()
    .refine((r): r is InsightRange => (INSIGHT_RANGES as readonly number[]).includes(r), {
      message: 'Use 7, 30 or 90',
    })
    .default(30),
});
export type InsightsQuery = z.input<typeof insightsQuerySchema>;

export const insightPointSchema = z.object({ date: z.iso.date(), value: z.number().int() });

/** One chart: daily values, the period total and the change vs the period before. */
export const insightMetricSchema = z.object({
  total: z.number().int(),
  previousTotal: z.number().int(),
  /** Null when the previous period was 0. */
  changePercent: z.number().nullable(),
  series: z.array(insightPointSchema),
});
export type InsightMetric = z.infer<typeof insightMetricSchema>;

/** GET /shop/insights. On Free only followers and visitors; the rest is null (upgrade prompt). */
export const shopInsightsSchema = z.object({
  range: z.number().int(),
  from: z.iso.date(),
  to: z.iso.date(),
  followerCount: z.number().int(),
  allInsights: z.boolean(),
  metrics: z.object({
    /** New followers per day. */
    followers: insightMetricSchema,
    /** Unique shop page visitors per day. */
    visitors: insightMetricSchema,
    /** New likes on the shop's offers per day (likes taken back the same day don't count). */
    likes: insightMetricSchema.nullable(),
    /** Times the shop's offers were shared (U-19). */
    shares: insightMetricSchema.nullable(),
    couponClicks: insightMetricSchema.nullable(),
    itemClicks: insightMetricSchema.nullable(),
    /** Unique customers with a delivered order or a redeemed coupon. */
    buyers: insightMetricSchema.nullable(),
    claims: insightMetricSchema.nullable(),
    redemptions: insightMetricSchema.nullable(),
    orders: insightMetricSchema.nullable(),
  }),
});
export type ShopInsights = z.infer<typeof shopInsightsSchema>;

const offerTotals = {
  views: z.number().int(),
  likes: z.number().int(),
  shares: z.number().int(),
  couponClicks: z.number().int(),
  claims: z.number().int(),
  redemptions: z.number().int(),
  /** Orders with an item linked to the offer. */
  orders: z.number().int(),
};

/** GET /shop/insights/offers: per-offer totals for the range (S-15). */
export const offerStatsListSchema = z.object({
  range: z.number().int(),
  from: z.iso.date(),
  to: z.iso.date(),
  offers: z.array(z.object({ offerId: z.string(), title: z.string(), ...offerTotals })),
});
export type OfferStatsList = z.infer<typeof offerStatsListSchema>;

/** GET /shop/insights/offers/:id: one offer's daily charts. */
export const offerInsightsSchema = z.object({
  offerId: z.string(),
  title: z.string(),
  range: z.number().int(),
  from: z.iso.date(),
  to: z.iso.date(),
  metrics: z.object({
    views: insightMetricSchema,
    likes: insightMetricSchema,
    shares: insightMetricSchema,
    couponClicks: insightMetricSchema,
    claims: insightMetricSchema,
    redemptions: insightMetricSchema,
    orders: insightMetricSchema,
  }),
});
export type OfferInsights = z.infer<typeof offerInsightsSchema>;
