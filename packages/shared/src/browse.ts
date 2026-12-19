import { z } from 'zod';
import { COUPON_DESIGNS, DiscountType, itemVariantSchema, OfferKind } from './catalog.js';
import { publicDeliverySchema } from './delivery.js';
import { placeRefSchema } from './places.js';
import { shopSocialLinksSchema } from './shop-social.js';
import { mediaSchema, shopTimingsSchema } from './shops.js';

/**
 * Public browsing (U-04 – U-10, U-19): no login needed. The browser sends a
 * location; the server never stores a guest's location (rule 1).
 */

export const RADII_KM = [1, 3, 5, 10, 20, 30] as const;
export const DEFAULT_RADIUS_KM = 5;
export const BROWSE_PAGE_SIZE = 20;
/**
 * Pages a nearby list (offers feed, shops, events, videos) can have: the API
 * keeps the best BROWSE_PAGE_SIZE × BROWSE_MAX_PAGES (200) of a circle (audit H4).
 */
export const BROWSE_MAX_PAGES = 10;

const queryBool = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Query of GET /browse/feed and GET /browse/shops. */
export const browseQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce
    .number()
    .refine((r) => (RADII_KM as readonly number[]).includes(r), {
      message: 'Radius must be 1, 3, 5, 10, 20 or 30 km',
    })
    .default(DEFAULT_RADIUS_KM),
  /** Category slug. */
  category: z.string().trim().max(60).optional(),
  openNow: queryBool.optional(),
  /** Only shops that take token bookings now (U-35): Appointments paid, bookings on, a session set. */
  appointments: queryBool.optional(),
  /** Only shops that take home-delivery orders now (Delivery paid and switched on). */
  delivery: queryBool.optional(),
  /** Search shop names, item names and offer titles; 2 letters ("AC", "TV") search shop names only. */
  q: z.string().trim().min(2).max(60).optional(),
  sort: z.enum(['distance', 'newest']).default('distance'),
  page: z.coerce.number().int().min(1).max(BROWSE_MAX_PAGES).default(1),
});
export type BrowseQuery = z.output<typeof browseQuerySchema>;

/**
 * Feed order (U-07, U-34): `popular` = highest score first (likes, nearness,
 * freshness and the Premium boost; PRD §10 "Feed ranking"), `distance` =
 * nearest first, `newest` = most recently published first.
 */
export const FEED_SORTS = ['popular', 'distance', 'newest'] as const;
export type FeedSort = (typeof FEED_SORTS)[number];

export const feedQuerySchema = browseQuerySchema.extend({
  /** offers = offer posts without a claimable coupon; coupons = posts with one, coupon-only posts included (U-07). */
  type: z.enum(['all', 'offers', 'coupons']).default('all'),
  /** Only posts with this kind of discount: % off, ₹ off, buy X get Y, free item (14 Dec 2026). */
  discountType: z.enum(DiscountType).optional(),
  sort: z.enum(FEED_SORTS).default('popular'),
});
export type FeedQuery = z.output<typeof feedQuerySchema>;

/** Query of GET /browse/banners. */
export const bannerQuerySchema = browseQuerySchema.pick({ lat: true, lng: true, radiusKm: true });

const latLng = z.object({ lat: z.number(), lng: z.number() });
const categoryRef = z.object({ slug: z.string(), name: z.string() });

export const shopSummarySchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  logo: mediaSchema.nullable(),
  category: categoryRef.nullable(),
  addressLine: z.string().nullable(),
  location: latLng,
  /** Metres from the searched location (rounded to ~1 km for caching; recompute on the device if needed). */
  distanceM: z.number().int(),
  isOpenNow: z.boolean(),
});
export type ShopSummary = z.infer<typeof shopSummarySchema>;

const offerCard = z.object({
  id: z.string(),
  /** `coupon` = a coupon-only post: no photos; the app draws the coupon card. */
  kind: z.enum(OfferKind),
  /** The coupon card template the owner picked; older cached items may lack it (draw `classic`). */
  couponDesign: z.enum(COUPON_DESIGNS).optional(),
  title: z.string(),
  /** The cover: the first of `images`; null for a coupon-only post. */
  poster: mediaSchema.nullable(),
  /** 1 to 3 photos, swiped on the card (U-05). */
  images: z.array(mediaSchema),
  likeCount: z.number().int(),
  discountType: z.enum(DiscountType),
  discountLabel: z.string(),
  validTo: z.iso.datetime(),
  publishedAt: z.iso.datetime().nullable(),
  /**
   * The shop's package shows a "Premium" label on its posts (Premium packages
   * by default). Optional: cached feed pages from before it may lack it.
   */
  premium: z.boolean().optional(),
});

const couponCard = z.object({
  id: z.string(),
  remaining: z.number().int(),
  expiresAt: z.iso.datetime(),
});

/** One card in the offers and coupons feed (U-05). */
export const feedItemSchema = z.object({
  offer: offerCard,
  coupon: couponCard.nullable(),
  shop: shopSummarySchema,
  /** Whether the caller liked this offer (U-29); null for guests. */
  liked: z.boolean().nullable(),
  /** Whether the caller saved this offer (U-39); null for guests. */
  saved: z.boolean().nullable(),
  /** Whether the caller follows this offer's shop (U-12; the post's "+ Follow"); null for guests. */
  following: z.boolean().nullable(),
  /** The caller owns this shop: no Follow button (owners can't follow their own shop). */
  ownShop: z.boolean(),
});
export type FeedItem = z.infer<typeof feedItemSchema>;

export const feedPageSchema = z.object({
  items: z.array(feedItemSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type FeedPage = z.infer<typeof feedPageSchema>;

/** Shops list and map pins (U-06). */
export const shopCardSchema = shopSummarySchema.extend({
  signboardPhoto: mediaSchema.nullable(),
  liveOffers: z.number().int(),
  liveCoupons: z.number().int(),
  followerCount: z.number().int(),
  /** Customers can book a token (optional: older cached lists don't carry it). */
  takesAppointments: z.boolean().optional(),
  /** Customers can order for home delivery. */
  delivers: z.boolean().optional(),
});
export type ShopCard = z.infer<typeof shopCardSchema>;

export const shopPageSchema = z.object({
  items: z.array(shopCardSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type ShopPage = z.infer<typeof shopPageSchema>;

export const publicItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  photo: mediaSchema.nullable(),
  price: z.number().int(),
  offerPrice: z.number().int().nullable(),
  discountPercent: z.number().int().nullable(),
  isOfferItem: z.boolean(),
  /** False when the item, or every one of its sizes, is out of stock. */
  inStock: z.boolean(),
  /**
   * The attributes its variants differ by, 1 or 2, e.g. ["Size", "Flavour"]
   * (decided 16 Dec 2026). Empty = one price.
   */
  optionNames: z.array(z.string()),
  /**
   * Variants in display order, each with its own price (decided 14 Dec 2026)
   * and one value per attribute (`options`); the customer picks a value for
   * each attribute and the cart sends the matching `variantId`. Only the
   * combinations the shop sells are listed. Empty = one price. With
   * variants, `price` / `offerPrice` are the cheapest one's ("from ₹X").
   */
  variants: z.array(itemVariantSchema),
});
export type PublicItem = z.infer<typeof publicItemSchema>;

/** `GET /browse/shops/:slug/items` (LIM-15): visible items, offer items first, 50 a page. */
export const publicItemPageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100).default(1),
});
export const publicItemPageSchema = z.object({
  items: z.array(publicItemSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type PublicItemPage = z.infer<typeof publicItemPageSchema>;

export const publicOfferSchema = offerCard.extend({
  /** Whether the caller liked this offer (U-29); null for guests. */
  liked: z.boolean().nullable(),
  /** Whether the caller saved this offer (U-39); null for guests. */
  saved: z.boolean().nullable(),
  terms: z.string().nullable(),
  validFrom: z.iso.datetime(),
  items: z.array(z.object({ id: z.string(), name: z.string() })),
  coupon: couponCard
    .extend({
      /** Null for guests; true if the logged-in user already has it. */
      claimed: z.boolean().nullable(),
      /** How many the shop gives out in all ("98 of 100 left"). */
      limit: z.number().int(),
    })
    .nullable(),
});
export type PublicOffer = z.infer<typeof publicOfferSchema>;

/** A live event tagged to the shop, on the public shop page (U-30). */
export const taggedEventSchema = z.object({
  id: z.string(),
  title: z.string(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  placeName: z.string(),
  poster: mediaSchema.nullable(),
  likeCount: z.number().int(),
});
export type TaggedEvent = z.infer<typeof taggedEventSchema>;

/** The public shop page (U-08, U-09), shared by link (U-19). */
export const publicShopSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  category: categoryRef.nullable(),
  /** The shop's pincode with its locality, district and state. */
  place: placeRefSchema.nullable(),
  logo: mediaSchema.nullable(),
  signboardPhoto: mediaSchema.nullable(),
  bannerImage: mediaSchema.nullable(),
  photos: z.array(mediaSchema),
  location: latLng.nullable(),
  addressLine: z.string().nullable(),
  landmark: z.string().nullable(),
  pincode: z.string().nullable(),
  timings: shopTimingsSchema.nullable(),
  isOpenNow: z.boolean(),
  whatsapp: z.string().nullable(),
  landline: z.string().nullable(),
  /** Social links the owner added; null ones aren't shown. */
  social: shopSocialLinksSchema,
  followerCount: z.number().int(),
  /** Null for guests. */
  isFollowing: z.boolean().nullable(),
  /** The caller owns this shop (show "Post your offers" / "Create scratch cards"); false for guests. */
  isOwner: z.boolean(),
  /** Whether the caller saved this shop (U-39); null for guests. */
  isSaved: z.boolean().nullable(),
  /** Home delivery details; null when the shop doesn't deliver (no add-on, or switched off). */
  delivery: publicDeliverySchema.nullable(),
  /** Customers can book a token (show "Book appointment"; sessions: GET /browse/shops/:slug/appointments). */
  takesAppointments: z.boolean(),
  /** Live offers, newest first. */
  offers: z.array(publicOfferSchema),
  /**
   * The first page (50) of visible items, offer items first (U-09); empty
   * when the shop doesn't take orders. More: GET /browse/shops/:slug/items?page=2.
   */
  items: z.array(publicItemSchema),
  itemsHasMore: z.boolean(),
  /** Live events the owner tagged to this shop, soonest first (U-30). */
  events: z.array(taggedEventSchema),
});
export type PublicShop = z.infer<typeof publicShopSchema>;

/** A shared offer link (U-19). */
export const offerPageSchema = publicOfferSchema.extend({
  shop: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    logo: mediaSchema.nullable(),
    addressLine: z.string().nullable(),
    location: latLng.nullable(),
    isOpenNow: z.boolean(),
    /** Whether the caller follows the shop; null for guests. */
    following: z.boolean().nullable(),
    /** The caller owns this shop: no Follow button. */
    ownShop: z.boolean(),
  }),
});
export type OfferPage = z.infer<typeof offerPageSchema>;

/** Area banners shown first (U-04). */
export const bannerSchema = z.object({
  id: z.string(),
  image: mediaSchema,
  shopSlug: z.string(),
  /** Open this offer, or the shop page when null. */
  offerId: z.string().nullable(),
});
export const bannerListSchema = z.object({ banners: z.array(bannerSchema) });
export type BannerList = z.infer<typeof bannerListSchema>;
