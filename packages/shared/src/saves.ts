import { z } from 'zod';
import { COUPON_DESIGNS, OfferKind } from './catalog.js';
import { mediaSchema } from './shops.js';

/**
 * Saved offers and shops (U-39). A private bookmark list: logged-in customers
 * (end users and shop owners, never staff) save a live offer post (not a
 * coupon-only post) or a live shop and find it again under Profile → Saved.
 * Nobody else sees it: there is no save count, the shop is never told and it
 * sends no notifications (following a shop, U-12, does that). Saving twice or
 * removing twice changes nothing.
 */

export const SAVE_LIMITS = {
  /** Saved offers per person; past it `SAVE_LIMIT_REACHED`. */
  MAX_OFFERS: 500,
  /** Saved shops per person; past it `SAVE_LIMIT_REACHED`. */
  MAX_SHOPS: 500,
  PAGE_SIZE: 20,
} as const;

/** Saves and removals per person per minute. */
export const SAVE_RATE_LIMIT = { limit: 60, windowSeconds: 60 } as const;

/** Answer of PUT and DELETE /offers/:id/save and /shops/:shopId/save. */
export const saveStateSchema = z.object({ saved: z.boolean() });
export type SaveState = z.infer<typeof saveStateSchema>;

/** Query of GET /me/saved/offers and /me/saved/shops, newest save first. */
export const savedPageQuerySchema = z.object({
  page: z.coerce
    .number()
    .int()
    .min(1)
    .max(Math.ceil(SAVE_LIMITS.MAX_OFFERS / SAVE_LIMITS.PAGE_SIZE))
    .default(1),
});
export type SavedPageQuery = z.output<typeof savedPageQuerySchema>;

const savedShopRef = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  logo: mediaSchema.nullable(),
});

/** One saved offer. Ended and removed offers stay in the list until removed. */
export const savedOfferSchema = z.object({
  offer: z.object({
    id: z.string(),
    kind: z.enum(OfferKind),
    couponDesign: z.enum(COUPON_DESIGNS),
    title: z.string(),
    /** The cover photo; null for a coupon-only post. */
    poster: mediaSchema.nullable(),
    discountLabel: z.string(),
    validTo: z.iso.datetime(),
  }),
  shop: savedShopRef,
  /** The offer page opens: the offer is live and its shop is live. False: show it as ended. */
  available: z.boolean(),
  savedAt: z.iso.datetime(),
});
export type SavedOffer = z.infer<typeof savedOfferSchema>;

export const savedOfferPageSchema = z.object({
  items: z.array(savedOfferSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type SavedOfferPage = z.infer<typeof savedOfferPageSchema>;

/** One saved shop. A paused or suspended shop stays in the list but can't be opened. */
export const savedShopSchema = savedShopRef.extend({
  category: z.object({ slug: z.string(), name: z.string() }).nullable(),
  addressLine: z.string().nullable(),
  isLive: z.boolean(),
  savedAt: z.iso.datetime(),
});
export type SavedShop = z.infer<typeof savedShopSchema>;

export const savedShopPageSchema = z.object({
  items: z.array(savedShopSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type SavedShopPage = z.infer<typeof savedShopPageSchema>;
