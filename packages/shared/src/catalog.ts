import { z } from 'zod';
import { mediaKeySchema, mediaSchema } from './shops.js';

/**
 * Shop catalogue (S-05 – S-09): items, offers and the coupon attached to an
 * offer. Money is integer paise. Offers need a paid plan, and the plan caps
 * how many are live at a time (Basic 20, Premium 80); coupons are capped by
 * the plan too. Store items are only for shops that take orders
 * (`shopTakesOrders`) and are not limited by the plan, with or without an
 * offer price (only by the `maxItemsPerShop` setting).
 */

/** Up to ₹10,00,000. */
const paise = z.number().int().positive().max(100_000_000);

/** An ISO date-time with offset, e.g. 2026-11-20T09:00:00+05:30, parsed to a Date. */
const dateTime = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

// ─── Items (S-06, S-07) ─────────────────────────────────────────────

/**
 * Items are not limited by the package, but a shop has at most the admin's
 * `maxItemsPerShop` setting (default 2,000; audit LIM-15: a shop page must
 * never load tens of thousands of rows; `ITEMS_LIMIT_REACHED { limit, count }`).
 * Lists come a page at a time.
 */
export const ITEM_LIMITS = {
  PAGE_SIZE: 50,
} as const;

/** Owner and staff lists (`GET /shop/items`, `GET /shop/offers`): one page, 1-based. */
export const catalogListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
});
export type CatalogListQuery = z.infer<typeof catalogListQuerySchema>;

const itemFields = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullish(),
  /** The shop's own grouping, e.g. "Sarees". */
  category: z.string().trim().max(50).nullish(),
  price: paise,
  /** Set = this is an offer item, listed first (S-07). Must be below the price. */
  offerPrice: paise.nullish(),
  inStock: z.boolean().default(true),
  isHidden: z.boolean().default(false),
});

const offerBelowPrice = (i: { price: number; offerPrice?: number | null }) =>
  i.offerPrice == null || i.offerPrice < i.price;
const offerBelowPriceIssue = {
  message: 'The offer price must be lower than the price',
  path: ['offerPrice'],
};

/**
 * Sizes or quantities of one item, each with its own price (decided 14 Dec
 * 2026), e.g. tea powder 2 kg / 4 kg / 5 kg / 6 kg. Since 16 Dec 2026 a
 * variant is one combination of up to 2 attributes, e.g. a cake by Size
 * (500 g, 1 kg) and Flavour (Chocolate, Vanilla): "1 kg · Chocolate" has its
 * own price and stock, and the owner leaves out combinations they don't sell.
 * Variants don't count against the package's item limit.
 */
export const ITEM_VARIANT_LIMITS = {
  /** Variants (combinations) per item. */
  MAX: 30,
  /** Attributes per item, e.g. Size and Flavour. */
  OPTIONS_MAX: 2,
  /** An attribute's name, e.g. "Flavour". */
  OPTION_NAME_MAX: 20,
  /** One value, e.g. "500 ml" or "Chocolate". */
  VALUE_MAX: 30,
} as const;

/** How a variant's values are joined in its label, e.g. "1 kg · Chocolate". */
export const VARIANT_LABEL_SEPARATOR = ' · ';

/** A variant's label: its values in attribute order, e.g. "1 kg · Chocolate". */
export const variantLabel = (options: readonly string[]): string =>
  options.join(VARIANT_LABEL_SEPARATOR);

/**
 * One variant in an item form. `id` keeps an existing one (carts that hold it
 * stay valid). `options` are its values in the order of the item's
 * `optionNames`; the server builds the label from them.
 */
export const itemVariantInputSchema = z
  .object({
    id: z.uuid().optional(),
    /** e.g. ["1 kg", "Chocolate"]. */
    options: z
      .array(z.string().trim().min(1, 'Enter a value').max(ITEM_VARIANT_LIMITS.VALUE_MAX))
      .min(1)
      .max(ITEM_VARIANT_LIMITS.OPTIONS_MAX),
    price: paise,
    offerPrice: paise.nullish(),
    inStock: z.boolean().default(true),
  })
  .refine(offerBelowPrice, offerBelowPriceIssue);
export type ItemVariantInput = z.input<typeof itemVariantInputSchema>;

/**
 * Body of POST /shop/items and PUT /shop/items/:id (the whole item). With
 * `variants`, `optionNames` names their 1 or 2 attributes (e.g. ["Size"] or
 * ["Size", "Flavour"]), every variant has one value per attribute, the
 * customer picks one variant and each has its own price; the item's `price`
 * and `offerPrice` are then ignored (the server copies the cheapest
 * variant's). Without, `price` is required and `optionNames` is ignored.
 */
export const itemInputSchema = itemFields
  .extend({
    price: paise.nullish(),
    photo: mediaKeySchema.nullish(),
    /** The attributes' names, e.g. ["Size", "Flavour"]; needed with variants. */
    optionNames: z
      .array(z.string().trim().min(1, 'Name this option').max(ITEM_VARIANT_LIMITS.OPTION_NAME_MAX))
      .max(ITEM_VARIANT_LIMITS.OPTIONS_MAX)
      .default([]),
    /** Up to ITEM_VARIANT_LIMITS.MAX variants, in display order; none = one price. */
    variants: z.array(itemVariantInputSchema).max(ITEM_VARIANT_LIMITS.MAX).default([]),
  })
  .superRefine((i, ctx) => {
    if (i.variants.length === 0) {
      if (i.price == null) {
        ctx.addIssue({ code: 'custom', path: ['price'], message: 'Enter the price' });
      } else if (i.offerPrice != null && i.offerPrice >= i.price) {
        ctx.addIssue({ code: 'custom', ...offerBelowPriceIssue });
      }
      return;
    }
    if (i.optionNames.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['optionNames'],
        message: 'Name the option, e.g. Size',
      });
      return;
    }
    const names = new Set<string>();
    i.optionNames.forEach((name, n) => {
      const key = name.toLowerCase();
      if (names.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['optionNames', n],
          message: 'This option is listed twice',
        });
      }
      names.add(key);
    });
    const seen = new Set<string>();
    i.variants.forEach((v, n) => {
      if (v.options.length !== i.optionNames.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['variants', n, 'options'],
          message: `Give a value for ${i.optionNames.join(' and ')}`,
        });
        return;
      }
      const key = v.options.map((o) => o.toLowerCase()).join('\u0000');
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['variants', n, 'options'],
          message: `${variantLabel(v.options)} is listed twice`,
        });
      }
      seen.add(key);
    });
    const ids = i.variants.flatMap((v) => (v.id ? [v.id] : []));
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'A variant is listed twice' });
    }
  });
export type ItemInput = z.input<typeof itemInputSchema>;

/** Bulk add (S-06): the web app parses the CSV and sends the rows; all or nothing. Single price only. */
export const importItemsSchema = z.object({
  items: z.array(itemFields.refine(offerBelowPrice, offerBelowPriceIssue)).min(1).max(200),
});
export type ImportItemsInput = z.input<typeof importItemsSchema>;

export const itemVariantSchema = z.object({
  id: z.string(),
  /** Its values in the order of the item's `optionNames`, e.g. ["1 kg", "Chocolate"]. */
  options: z.array(z.string()),
  /** The values joined, e.g. "1 kg · Chocolate"; what orders show. */
  label: z.string(),
  price: z.number().int(),
  offerPrice: z.number().int().nullable(),
  /** Whole percent off when there is an offer price. */
  discountPercent: z.number().int().nullable(),
  inStock: z.boolean(),
});
export type ItemVariant = z.infer<typeof itemVariantSchema>;

export const itemSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  photo: mediaSchema.nullable(),
  /** With variants: the cheapest size's price ("from ₹X"). */
  price: z.number().int(),
  offerPrice: z.number().int().nullable(),
  /** Whole percent off when there is an offer price. */
  discountPercent: z.number().int().nullable(),
  isOfferItem: z.boolean(),
  inStock: z.boolean(),
  isHidden: z.boolean(),
  /** The attributes its variants differ by, e.g. ["Size", "Flavour"]; empty = one price. */
  optionNames: z.array(z.string()),
  /** Variants in display order; empty = one price. */
  variants: z.array(itemVariantSchema),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Item = z.infer<typeof itemSchema>;

export const itemListSchema = z.object({
  /** This page (ITEM_LIMITS.PAGE_SIZE), offer items first (S-07). */
  items: z.array(itemSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
  /** All the shop's items, hidden ones too. */
  total: z.number().int(),
  /** The `maxItemsPerShop` setting; `total` can be above it after the admin lowers it. */
  limit: z.number().int(),
  /**
   * False when the shop doesn't take orders (no active Delivery add-on, or
   * delivery switched off): items can't be added or edited and are hidden
   * from customers until delivery is live again.
   */
  itemsEnabled: z.boolean(),
});
export type ItemList = z.infer<typeof itemListSchema>;

// ─── Offers (S-08) ──────────────────────────────────────────────────

export const DiscountType = {
  PERCENT: 'percent',
  FLAT: 'flat',
  BUY_X_GET_Y: 'buy_x_get_y',
  FREE_ITEM: 'free_item',
} as const;
export type DiscountType = (typeof DiscountType)[keyof typeof DiscountType];

/**
 * `offer` = an offer post with 1 to 3 photos and an optional coupon (S-08, S-09).
 * `coupon` = a coupon-only post (decided 10 Dec 2026): no photos (the app draws
 * the coupon card), takes a coupon slot of the package and never an offer
 * slot, and shows only while its coupon can be claimed. The kind is set on
 * create and never changes.
 */
export const OfferKind = {
  OFFER: 'offer',
  COUPON: 'coupon',
} as const;
export type OfferKind = (typeof OfferKind)[keyof typeof OfferKind];

/**
 * Coupon card templates the web app draws (decided 11 Dec 2026). The owner
 * picks one; it shows on a coupon-only post and on the scratch card of any
 * coupon. Cosmetic, so it can change even after the first claim.
 */
export const COUPON_DESIGNS = ['classic', 'festive', 'paper', 'gold', 'neon'] as const;
export type CouponDesign = (typeof COUPON_DESIGNS)[number];

/**
 * How long a post can run (decided 14 Dec 2026): at most the `offerMaxDays`
 * setting (default 90) from its start, checked by the server
 * (`VALIDATION_FAILED` on `validTo`); the schema only stops anything above
 * a year. `offerPurgeDays` (default 7) after a post ends, its photos, terms,
 * linked items, likes and saves are deleted; Insights keeps its numbers.
 */
export const OFFER_LIMITS = { MAX_DAYS_CEILING: 366 } as const;

/** Photos per offer post (S-08): at least one, at most three; the first is the cover. */
export const OFFER_PHOTOS = { MIN: 1, MAX: 3 } as const;

/**
 * 1 to 3 photo keys from POST /shop/catalog/uploads (kind `poster`), in display
 * order. An empty list passes here so the server can answer with the specific
 * code OFFER_IMAGE_REQUIRED instead of a generic validation error.
 */
export const postPhotosSchema = z
  .array(mediaKeySchema)
  .max(OFFER_PHOTOS.MAX, { message: `Add at most ${OFFER_PHOTOS.MAX} photos` })
  .refine((keys) => new Set(keys).size === keys.length, { message: 'A photo is listed twice' });

/** Body of POST /shop/offers and PUT /shop/offers/:id. */
export const offerInputSchema = z
  .object({
    /** Set on create; an edit must send the post's own kind. */
    kind: z.enum(OfferKind).default('offer'),
    /** The coupon card template (COUPON_DESIGNS). */
    couponDesign: z.enum(COUPON_DESIGNS).default('classic'),
    title: z.string().trim().min(3).max(100),
    /** Offer: 1 to 3 photos (S-08), it can't be saved without one. Coupon-only: none. */
    images: postPhotosSchema.default([]),
    discountType: z.enum(DiscountType),
    /** percent: 1–100; flat: paise off. Not used for buy-X-get-Y or free item. */
    discountValue: z.number().int().positive().nullish(),
    buyQty: z.number().int().min(1).max(99).nullish(),
    getQty: z.number().int().min(1).max(99).nullish(),
    terms: z.string().trim().max(1000).nullish(),
    validFrom: dateTime,
    validTo: dateTime,
    /**
     * Items this offer applies to. Optional, and only for shops that take
     * orders; other shops describe the items in the title or terms (e.g. a
     * free-item offer: "Free bangle box on ₹500").
     */
    itemIds: z.array(z.uuid()).max(50).default([]),
  })
  .superRefine((o, ctx) => {
    const need = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (o.discountType === 'percent' && (o.discountValue == null || o.discountValue > 100)) {
      need('discountValue', 'Enter a percentage from 1 to 100');
    }
    if (o.discountType === 'flat' && o.discountValue == null) {
      need('discountValue', 'Enter the amount off');
    }
    if (o.discountType === 'buy_x_get_y' && (o.buyQty == null || o.getQty == null)) {
      need('buyQty', 'Enter how many to buy and how many free');
    }
    if (o.kind === 'coupon' && o.images.length > 0) {
      need('images', 'A coupon has no photos: the app designs the coupon card');
    }
    if (o.validTo <= o.validFrom) need('validTo', 'The end must be after the start');
    if (o.validTo.getTime() - o.validFrom.getTime() > OFFER_LIMITS.MAX_DAYS_CEILING * 86_400_000) {
      need('validTo', 'An offer can run for at most a year');
    }
  });
export type OfferInput = z.input<typeof offerInputSchema>;

/** Turn on (or change) the coupon for an offer (S-09). One per user. */
export const couponInputSchema = z.object({
  /** How many people can claim it in total. */
  totalLimit: z.number().int().min(1).max(100_000),
  /** Defaults to the offer's end; never later than it. */
  expiresAt: dateTime.optional(),
});
export type CouponInput = z.input<typeof couponInputSchema>;

/**
 * What the owner sees: `status` is stored; `state` adds time, e.g. an active
 * offer before validFrom is `scheduled`, after validTo `expired`.
 */
export const OfferState = {
  DRAFT: 'draft',
  SCHEDULED: 'scheduled',
  LIVE: 'live',
  PAUSED: 'paused',
  EXPIRED: 'expired',
  ENDED: 'ended',
  REMOVED: 'removed',
} as const;
export type OfferState = (typeof OfferState)[keyof typeof OfferState];

export const couponSummarySchema = z.object({
  id: z.string(),
  totalLimit: z.number().int(),
  claimedCount: z.number().int(),
  redeemedCount: z.number().int(),
  remaining: z.number().int(),
  expiresAt: z.iso.datetime(),
  isActive: z.boolean(),
});
export type CouponSummary = z.infer<typeof couponSummarySchema>;

export const ownerOfferSchema = z.object({
  id: z.string(),
  /** `coupon` = a coupon-only post: no photos, takes a coupon slot only. */
  kind: z.enum(OfferKind),
  couponDesign: z.enum(COUPON_DESIGNS),
  title: z.string(),
  /** The cover: the first of `images` (kept for older clients). */
  poster: mediaSchema.nullable(),
  /** 1 to 3 photos in display order (S-08). Older drafts may have none until edited. */
  images: z.array(mediaSchema),
  likeCount: z.number().int(),
  discountType: z.enum(DiscountType),
  discountValue: z.number().int().nullable(),
  buyQty: z.number().int().nullable(),
  getQty: z.number().int().nullable(),
  /** Short text, e.g. "20% off", "₹50 off", "Buy 2 get 1 free". */
  discountLabel: z.string(),
  terms: z.string().nullable(),
  validFrom: z.iso.datetime(),
  validTo: z.iso.datetime(),
  state: z.enum(OfferState),
  /** Why a manager removed it. */
  statusReason: z.string().nullable(),
  items: z.array(z.object({ id: z.string(), name: z.string() })),
  coupon: couponSummarySchema.nullable(),
  /** True once someone claimed the coupon: discount, terms, dates and coupon limits can't change. */
  locked: z.boolean(),
  /**
   * When an ended post's photos and details are deleted (the `offerPurgeDays`
   * setting after it ended; Insights keeps its numbers). Null while it can
   * still run. Until then the owner can change the dates to run it again.
   */
  deletesAt: z.iso.datetime().nullable(),
  publishedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OwnerOffer = z.infer<typeof ownerOfferSchema>;

/**
 * `GET /shop/offers`, a page (ITEM_LIMITS.PAGE_SIZE) at a time (LIM-15):
 * drafts, live, scheduled and paused offers first, then ended and removed
 * ones; newest first inside each.
 */
export const ownerOfferListSchema = z.object({
  offers: z.array(ownerOfferSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
});
export type OwnerOfferList = z.infer<typeof ownerOfferListSchema>;

/** "20% off", "₹50 off", "Buy 2 get 1 free", "Free item". */
export function discountLabel(o: {
  discountType: DiscountType;
  discountValue: number | null;
  buyQty: number | null;
  getQty: number | null;
}): string {
  switch (o.discountType) {
    case 'percent':
      return `${o.discountValue ?? 0}% off`;
    case 'flat':
      return `₹${formatRupees(o.discountValue ?? 0)} off`;
    case 'buy_x_get_y':
      return `Buy ${o.buyQty ?? 1} get ${o.getQty ?? 1} free`;
    case 'free_item':
      return 'Free item';
  }
}

/** 5000 paise → "50"; 5050 → "50.50". */
export function formatRupees(paiseAmount: number): string {
  const rupees = paiseAmount / 100;
  return Number.isInteger(rupees) ? rupees.toLocaleString('en-IN') : rupees.toFixed(2);
}
