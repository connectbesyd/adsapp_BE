import { z } from 'zod';
import { RADII_KM, DEFAULT_RADIUS_KM, FEED_SORTS, BROWSE_MAX_PAGES } from './browse.js';
import { postPhotosSchema } from './catalog.js';
import { IMAGE_CONTENT_TYPES, mediaSchema, SHOP_LIMITS } from './shops.js';

/**
 * Paid local events (U-30 – U-33). Any logged-in end user or shop owner (not
 * staff) posts an event with 1 to 3 photos; it stays a draft that only the
 * poster sees until its payment is verified, then shows in the Events feed to
 * everyone in the radius until it ends. Reports never hide an event; only a
 * manager pauses or removes it (A-11b).
 */

export const EVENT_LIMITS = {
  TITLE_MAX: 80,
  DESCRIPTION_MAX: 1000,
  PLACE_NAME_MAX: 120,
  /** Drafts a person can start per day. */
  DRAFTS_PER_DAY: 10,
} as const;

/** What kind of event it is (19 Dec 2026): a tag on the event page. */
export const EVENT_CATEGORIES = [
  'contest',
  'sale',
  'workshop',
  'music',
  'festival',
  'other',
] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];
export const EVENT_CATEGORY_LABELS: Record<EventCategory, string> = {
  contest: 'Contest',
  sale: 'Sale',
  workshop: 'Workshop',
  music: 'Music',
  festival: 'Festival',
  other: 'Other',
};

/** Stored status + time → what the poster sees: a live or paused event past its end is `ended`. */
export const EventState = {
  /** Not paid yet; only the poster sees it. */
  DRAFT: 'draft',
  LIVE: 'live',
  /** Paused by a manager (A-11b); a manager can restore it. */
  PAUSED: 'paused',
  ENDED: 'ended',
  /** Removed by a manager (A-11b). */
  REMOVED: 'removed',
} as const;
export type EventState = (typeof EventState)[keyof typeof EventState];

const dateTime = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

/** Body of POST /events and PUT /events/:id. */
export const eventInputSchema = z
  .object({
    title: z.string().trim().min(3).max(EVENT_LIMITS.TITLE_MAX),
    description: z.string().trim().min(1).max(EVENT_LIMITS.DESCRIPTION_MAX),
    startsAt: dateTime,
    endsAt: dateTime,
    /** Where it happens: GPS, a place search or a map pin, inside an active Adsapp area. */
    location: z.object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    }),
    placeName: z.string().trim().min(2).max(EVENT_LIMITS.PLACE_NAME_MAX),
    /** The event's type; older clients that don't send it get "other". Can change after paying. */
    category: z.enum(EVENT_CATEGORIES).default('other'),
    /** 1 to 3 photo keys from POST /events/uploads, cover first. */
    images: postPhotosSchema,
    /** Shop owners only: show the event on their own shop's page. */
    tagMyShop: z.boolean().default(false),
  })
  .superRefine((e, ctx) => {
    if (e.endsAt <= e.startsAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsAt'],
        message: 'The end must be after the start',
      });
    }
  });
export type EventInput = z.input<typeof eventInputSchema>;

/** POST /events/uploads: a pre-signed PUT for one event photo. */
export const eventUploadSchema = z.object({
  contentType: z.enum(IMAGE_CONTENT_TYPES),
  size: z.number().int().positive().max(SHOP_LIMITS.MAX_UPLOAD_BYTES),
});
export type EventUploadInput = z.input<typeof eventUploadSchema>;

const latLng = z.object({ lat: z.number(), lng: z.number() });

/** The tagged shop, shown only while it is live. */
const eventShopTag = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  logo: mediaSchema.nullable(),
});

/** The poster's own view (U-32). */
export const myEventSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  location: latLng.nullable(),
  placeName: z.string(),
  category: z.enum(EVENT_CATEGORIES),
  /** The cover: the first of `images`. */
  poster: mediaSchema.nullable(),
  images: z.array(mediaSchema),
  state: z.enum(EventState),
  /** Why a manager paused or removed it. */
  statusReason: z.string().nullable(),
  likeCount: z.number().int(),
  goingCount: z.number().int(),
  shop: eventShopTag.nullable(),
  /** Paid: title, description and photos can still change, but not the dates or the place. */
  paid: z.boolean(),
  /** The payment that made it live, with its GST invoice (GET /events/payments/:id/invoice). */
  payment: z
    .object({
      id: z.string(),
      /** Incl. GST (paise). */
      amount: z.number().int(),
      status: z.enum(['created', 'paid', 'failed', 'refunded', 'partially_refunded']),
      invoiceNumber: z.string().nullable(),
      paidAt: z.iso.datetime().nullable(),
    })
    .nullable(),
  wentLiveAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type MyEvent = z.infer<typeof myEventSchema>;
export const myEventListSchema = z.object({ events: z.array(myEventSchema) });
export type MyEventList = z.infer<typeof myEventListSchema>;

/** One card in the Events feed (U-30). */
export const eventCardSchema = z.object({
  id: z.string(),
  title: z.string(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  placeName: z.string(),
  category: z.enum(EVENT_CATEGORIES),
  location: latLng,
  /** Metres from the searched location (rounded to ~1 km for caching). */
  distanceM: z.number().int(),
  poster: mediaSchema.nullable(),
  images: z.array(mediaSchema),
  likeCount: z.number().int(),
  /** Whether the caller liked it (U-29); null for guests. */
  liked: z.boolean().nullable(),
  /** The poster's first name, or the tagged shop when there is one. */
  postedBy: z.object({ name: z.string(), shop: eventShopTag.nullable() }),
});
export type EventCard = z.infer<typeof eventCardSchema>;

export const eventFeedPageSchema = z.object({
  items: z.array(eventCardSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type EventFeedPage = z.infer<typeof eventFeedPageSchema>;

/** A shared event link (U-19, U-30): the card plus the description. */
export const eventPageSchema = eventCardSchema.omit({ distanceM: true }).extend({
  description: z.string(),
  /** People who tapped "I'm going". */
  goingCount: z.number().int(),
  /** Whether the caller is going; null for guests. */
  going: z.boolean().nullable(),
});
export type EventPage = z.infer<typeof eventPageSchema>;

/** Query of GET /browse/events (same radius rules as the offers feed). */
export const eventFeedQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce
    .number()
    .refine((r) => (RADII_KM as readonly number[]).includes(r), {
      message: 'Radius must be 1, 3, 5, 10, 20 or 30 km',
    })
    .default(DEFAULT_RADIUS_KM),
  /** Search event titles and place names. */
  q: z.string().trim().min(2).max(60).optional(),
  sort: z.enum(FEED_SORTS).default('popular'),
  page: z.coerce.number().int().min(1).max(BROWSE_MAX_PAGES).default(1),
});
export type EventFeedQuery = z.output<typeof eventFeedQuerySchema>;

/** Answer of PUT/DELETE /events/:id/going: redraw the button and the count from it. */
export const eventGoingStateSchema = z.object({
  going: z.boolean(),
  goingCount: z.number().int(),
});
export type EventGoingState = z.infer<typeof eventGoingStateSchema>;

/** GET /events/pricing: what posting an event costs now (U-31). */
export const eventPricingSchema = z.object({
  /** False until the company sets a price (and while online payment is off). */
  available: z.boolean(),
  /** Excl. GST (paise). */
  price: z.number().int(),
  /** What the poster pays, incl. GST (paise). */
  priceWithGst: z.number().int(),
  /** An event must end at most this many days after it is posted. */
  maxDays: z.number().int(),
});
export type EventPricing = z.infer<typeof eventPricingSchema>;

/** POST /events/:id/checkout: open Razorpay Checkout with these (one-time order). */
export const eventCheckoutSchema = z.object({
  paymentId: z.string(),
  /** Pass as `order_id` to Razorpay Checkout. */
  razorpayOrderId: z.string(),
  /** Razorpay key id (public) for Checkout. */
  keyId: z.string(),
  /** Incl. GST (paise). */
  amount: z.number().int(),
  currency: z.literal('INR'),
  description: z.string(),
});
export type EventCheckout = z.infer<typeof eventCheckoutSchema>;

/** POST /events/:id/checkout/verify: the three values Checkout returns after paying. */
export const verifyEventPaymentSchema = z.object({
  razorpayOrderId: z.string().trim().min(1).max(64),
  razorpayPaymentId: z.string().trim().min(1).max(64),
  razorpaySignature: z.string().trim().min(1).max(256),
});
export type VerifyEventPaymentInput = z.input<typeof verifyEventPaymentSchema>;
