import { z } from 'zod';
import { DEFAULT_RADIUS_KM, RADII_KM } from './browse.js';
import { IMAGE_CONTENT_TYPES, mediaSchema, SHOP_LIMITS } from './shops.js';

/**
 * Reel requests (CR-12 – CR-14). A shop owner (not staff) of a live shop asks
 * for an ad reel; only approved creators near the shop see it and call or
 * WhatsApp the shop's public numbers. Adsapp takes no part in the deal: no
 * chat, no applications, no payment, no commission. Never in public browse.
 */

export const REEL_REQUEST_LIMITS = {
  TITLE_MAX: 80,
  DETAILS_MAX: 1000,
  OFFER_MAX: 200,
  PHOTOS_MAX: 3,
  CATEGORIES_MAX: 3,
} as const;

const dateTime = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

/** POST /shop/reel-requests and PUT /shop/reel-requests/:id. */
export const reelRequestInputSchema = z.object({
  title: z.string().trim().min(3).max(REEL_REQUEST_LIMITS.TITLE_MAX),
  details: z.string().trim().min(10).max(REEL_REQUEST_LIMITS.DETAILS_MAX),
  /** Free text Adsapp doesn't check, e.g. "₹2,000" or "dinner for two". */
  creatorOffer: z.string().trim().max(REEL_REQUEST_LIMITS.OFFER_MAX).nullish(),
  /** 0 to 3 keys from POST /shop/reel-requests/uploads. */
  images: z.array(z.string().min(1).max(300)).max(REEL_REQUEST_LIMITS.PHOTOS_MAX).default([]),
  categoryIds: z.array(z.uuid()).max(REEL_REQUEST_LIMITS.CATEGORIES_MAX).default([]),
  /** At most `reelRequestMaxDays` away. */
  endsAt: dateTime,
});
export type ReelRequestInput = z.input<typeof reelRequestInputSchema>;

export const ReelRequestStatus = {
  OPEN: 'open',
  CLOSED: 'closed',
  /** Removed by a manager (CR-14). */
  REMOVED: 'removed',
} as const;
export type ReelRequestStatus = (typeof ReelRequestStatus)[keyof typeof ReelRequestStatus];

const categoryRef = z.object({ id: z.string(), name: z.string() });

/** The shop's own request, with its numbers. */
export const shopReelRequestSchema = z.object({
  id: z.string(),
  title: z.string(),
  details: z.string(),
  creatorOffer: z.string().nullable(),
  images: z.array(mediaSchema),
  categories: z.array(categoryRef),
  endsAt: z.iso.datetime(),
  /** open, closed, removed, or ended (past its end date). */
  state: z.enum(['open', 'closed', 'removed', 'ended']),
  views: z.number().int(),
  contactTaps: z.number().int(),
  createdAt: z.iso.datetime(),
});
export type ShopReelRequest = z.infer<typeof shopReelRequestSchema>;

export const shopReelRequestListSchema = z.object({
  items: z.array(shopReelRequestSchema),
  openCount: z.number().int(),
  maxOpen: z.number().int(),
});
export type ShopReelRequestList = z.infer<typeof shopReelRequestListSchema>;

/** GET /creator/reel-requests. */
export const creatorReelRequestQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce
    .number()
    .refine((r) => (RADII_KM as readonly number[]).includes(r), {
      message: 'Radius must be 1, 3, 5, 10, 20 or 30 km',
    })
    .default(DEFAULT_RADIUS_KM),
  categoryId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).max(50).default(1),
});
export type CreatorReelRequestQuery = z.output<typeof creatorReelRequestQuerySchema>;

/** A request as creators see it. */
export const creatorReelRequestSchema = z.object({
  id: z.string(),
  title: z.string(),
  details: z.string(),
  creatorOffer: z.string().nullable(),
  images: z.array(mediaSchema),
  categories: z.array(categoryRef),
  endsAt: z.iso.datetime(),
  distanceM: z.number().int(),
  shop: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    logo: mediaSchema.nullable(),
    category: z.string().nullable(),
    whatsapp: z.string().nullable(),
    phone: z.string().nullable(),
  }),
});
export type CreatorReelRequest = z.infer<typeof creatorReelRequestSchema>;

export const creatorReelRequestPageSchema = z.object({
  items: z.array(creatorReelRequestSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type CreatorReelRequestPage = z.infer<typeof creatorReelRequestPageSchema>;

/** POST /creator/reel-requests/:id/contact: a Call or WhatsApp tap (counted once a day). */
export const reelRequestContactSchema = z.object({ via: z.enum(['call', 'whatsapp']) });
export type ReelRequestContactInput = z.input<typeof reelRequestContactSchema>;

/** POST /shop/reel-requests/uploads: a pre-signed PUT for one photo. */
export const reelRequestUploadSchema = z.object({
  contentType: z.enum(IMAGE_CONTENT_TYPES),
  size: z.number().int().positive().max(SHOP_LIMITS.MAX_UPLOAD_BYTES),
});
export type ReelRequestUploadInput = z.input<typeof reelRequestUploadSchema>;
