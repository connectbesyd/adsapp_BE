import { z } from 'zod';
import { phoneSchema } from './auth.js';
import { ShopStatus } from './enums.js';
import { pincodeSchema, placeRefSchema } from './places.js';
import { PLAN_CODES } from './plans.js';
import { shopSocialLinksSchema } from './shop-social.js';

/**
 * Shop registration wizard, status card, uploads and staff (S-02, S-03, S-18).
 * The API validates with these; the web app reuses them for its forms.
 */

export const SHOP_LIMITS = {
  /** Extra photos besides the shop-front photo and banner (PRD "[N]": confirm with the company). */
  MAX_PHOTOS: 8,
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
  /** Delivery radius cap, same as the search radius cap. */
  MAX_DELIVERY_RADIUS_M: 30_000,
} as const;

/** Wizard steps; `wizardStep` on the shop is the last one completed. */
export const ShopWizardStep = {
  BASICS: 1,
  LOCATION: 2,
  PHOTOS: 3,
  CONTACT: 4,
} as const;

// ─── Shop QR code ───────────────────────────────────────────────────

/**
 * A shop's QR code holds its id (decided 16 Dec 2026), as the link `/s/<shop id>`,
 * so a phone camera opens it. The id never changes; the public shop endpoints
 * take the slug or the id. A slug always ends in `-` + 4 base-36 characters
 * (`makeSlug`), so it never looks like an id.
 */
export function isShopId(value: string): boolean {
  return z.uuid().safeParse(value).success;
}

/** Path the shop's QR code opens: the web app moves it on to `/s/<slug>`. */
export function shopQrPath(shopId: string): string {
  return `/s/${shopId}`;
}

// ─── Timings ────────────────────────────────────────────────────────

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use 24-hour HH:MM');

/** One opening period. Overnight hours are two periods (e.g. 18:00–24:00 and 00:00–02:00). */
const timeRange = z
  .object({ open: hhmm, close: hhmm })
  .refine((r) => r.open < r.close, { message: 'Closing time must be after opening time' });

const dayHours = z
  .array(timeRange)
  .max(3)
  .refine(
    (ranges) => {
      const sorted = [...ranges].sort((a, b) => a.open.localeCompare(b.open));
      return sorted.every((r, i) => i === 0 || sorted[i - 1]!.close <= r.open);
    },
    { message: 'Opening periods overlap' },
  );

/** Opening hours per weekday plus the weekly holiday(s). An empty day = closed. */
export const shopTimingsSchema = z.object({
  mon: dayHours,
  tue: dayHours,
  wed: dayHours,
  thu: dayHours,
  fri: dayHours,
  sat: dayHours,
  sun: dayHours,
  holidays: z.array(z.enum(WEEKDAYS)).max(7).default([]),
});
export type ShopTimings = z.infer<typeof shopTimingsSchema>;

/** The wizard's default: every day 9 AM–9 PM, no holiday. */
export const DEFAULT_SHOP_TIMINGS: ShopTimings = {
  mon: [{ open: '09:00', close: '21:00' }],
  tue: [{ open: '09:00', close: '21:00' }],
  wed: [{ open: '09:00', close: '21:00' }],
  thu: [{ open: '09:00', close: '21:00' }],
  fri: [{ open: '09:00', close: '21:00' }],
  sat: [{ open: '09:00', close: '21:00' }],
  sun: [{ open: '09:00', close: '21:00' }],
  holidays: [],
};

// ─── Uploads (pre-signed PUT, never through the API) ────────────────

export const ShopMediaKind = {
  LOGO: 'logo',
  SIGNBOARD: 'signboard',
  BANNER: 'banner',
  PHOTO: 'photo',
  /** Item photo (S-06). */
  ITEM: 'item',
  /** Offer poster (S-08). */
  POSTER: 'poster',
  /** Area banner for the home feed (U-04), Premium only; 1600 × 600. */
  AREA_BANNER: 'area_banner',
} as const;
export type ShopMediaKind = (typeof ShopMediaKind)[keyof typeof ShopMediaKind];

export const IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** A storage key returned by POST /shop/uploads. */
export const mediaKeySchema = z.string().min(1).max(300);
const mediaKey = mediaKeySchema;

export const shopUploadSchema = z.object({
  kind: z.enum(ShopMediaKind),
  contentType: z.enum(IMAGE_CONTENT_TYPES),
  /** File size in bytes; the upload must send exactly this many bytes. */
  size: z.number().int().positive().max(SHOP_LIMITS.MAX_UPLOAD_BYTES),
});
export type ShopUploadInput = z.input<typeof shopUploadSchema>;

/** Uploads staff can make too (POST /shop/catalog/uploads): item photos and offer posters. */
export const catalogUploadSchema = shopUploadSchema.extend({
  kind: z.enum([ShopMediaKind.ITEM, ShopMediaKind.POSTER]),
});
export type CatalogUploadInput = z.input<typeof catalogUploadSchema>;

export const uploadTicketSchema = z.object({
  /**
   * Where the file goes (private, `private/incoming/…`). Once the PUT succeeds,
   * send this key to the matching `…/uploads/confirm`; save the key it returns.
   */
  key: z.string(),
  /** PUT the file here with the headers below. */
  uploadUrl: z.string(),
  headers: z.record(z.string(), z.string()),
  /** Seconds the upload URL stays valid. */
  expiresIn: z.number().int(),
});
export type UploadTicket = z.infer<typeof uploadTicketSchema>;

// ─── Wizard steps (each PUT replaces that step's fields) ────────────

/** Step 1 — also the body of POST /shop, which creates the shop. */
export const shopBasicsSchema = z.object({
  name: z.string().trim().min(2).max(80),
  categoryId: z.uuid(),
  description: z.string().trim().max(500).nullish(),
  /** Upload after the shop exists (POST /shop/uploads needs it), then PUT basics again. */
  logo: mediaKey.nullish(),
});
export type ShopBasicsInput = z.input<typeof shopBasicsSchema>;

export const REFERRAL_CODE_MAX = 30;

/**
 * Optional referral code typed when the shop is created (16 Dec 2026). Kept as
 * typed (trimmed, upper case) so the company can see whose code it was; it is
 * not checked when typed and can't be changed later. Empty = none. When it is a
 * creator's code (dashes ignored, `shops.referral_code_key`), the shop counts on
 * that creator's dashboard; it brings no coins or points (18 Dec 2026).
 */
export const referralCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .max(REFERRAL_CODE_MAX)
  .regex(/^[A-Z0-9-]*$/, 'Use letters, numbers and - only')
  .transform((v) => v || null);

/** Step 1 when it creates the shop (POST /shop): basics + the optional referral code. */
export const createShopSchema = shopBasicsSchema.extend({
  referralCode: referralCodeSchema.nullish(),
});
export type CreateShopInput = z.input<typeof createShopSchema>;

/**
 * Step 2 — the pin (anywhere in India) and the address. The pincode is
 * required and must be a real one (India Post directory); it makes the shop
 * part of that place.
 */
export const shopLocationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  addressLine: z.string().trim().min(5).max(200),
  landmark: z.string().trim().max(100).nullish(),
  pincode: pincodeSchema,
});
export type ShopLocationInput = z.input<typeof shopLocationSchema>;

/**
 * Step 3 — all optional (the owner can skip it and add photos later): the
 * shop-front photo, the banner and up to MAX_PHOTOS more. Without photos the
 * web app shows the category's placeholder image.
 */
export const shopPhotosSchema = z.object({
  signboardPhoto: mediaKey.nullish(),
  bannerImage: mediaKey.nullish(),
  photos: z.array(mediaKey).max(SHOP_LIMITS.MAX_PHOTOS).default([]),
});
export type ShopPhotosInput = z.input<typeof shopPhotosSchema>;

/** Step 4 — WhatsApp is prefilled from the owner's verified phone. */
export const shopContactSchema = z.object({
  timings: shopTimingsSchema,
  whatsapp: phoneSchema,
  landline: z
    .string()
    .trim()
    .regex(/^\+?[0-9][0-9\s-]{5,18}$/, 'Enter a valid phone number')
    .nullish(),
});
export type ShopContactInput = z.input<typeof shopContactSchema>;

/** Last step — "Publish my shop". */
export const publishShopSchema = z.object({
  acceptTerms: z.literal(true, 'Accept the shop terms to publish'),
});

// ─── Responses ──────────────────────────────────────────────────────

/** The WebP sizes of an image (see IMAGE_PROFILES); older images have the same URL in each. */
export const imageSizesSchema = z.object({ sm: z.string(), md: z.string(), lg: z.string() });
export type ImageSizes = z.infer<typeof imageSizesSchema>;

/** A stored image: `url` is the medium size; pick from `sizes` for thumbnails or full screen. */
export const mediaSchema = z.object({ key: z.string(), url: z.string(), sizes: imageSizesSchema });
export type Media = z.infer<typeof mediaSchema>;

export const categorySchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  icon: z.string().nullable(),
});
export type Category = z.infer<typeof categorySchema>;

/** Fields still needed before "Publish my shop" works. */
export const ShopRequiredField = {
  NAME: 'name',
  CATEGORY: 'category',
  LOCATION: 'location',
  TIMINGS: 'timings',
  WHATSAPP: 'whatsapp',
} as const;
export type ShopRequiredField = (typeof ShopRequiredField)[keyof typeof ShopRequiredField];

/** The single status card on the dashboard (S-03). */
export const shopStatusCardSchema = z.object({
  status: z.enum(ShopStatus),
  /** Why the shop is paused or suspended. */
  statusReason: z.string().nullable(),
  /** Last completed wizard step (0–5); resume at the next one. */
  wizardStep: z.number().int(),
  missing: z.array(z.enum(ShopRequiredField)),
  publishedAt: z.iso.datetime().nullable(),
  /** When a `going_live` shop goes live: show the countdown to this time. */
  goLiveAt: z.iso.datetime().nullable(),
  wentLiveAt: z.iso.datetime().nullable(),
});
export type ShopStatusCard = z.infer<typeof shopStatusCardSchema>;

/** The shop as its owner and staff see it in the dashboard (and the wizard preview). */
export const ownerShopSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  category: categorySchema.nullable(),
  /** The shop's pincode with its names; null until the location is saved. */
  place: placeRefSchema.nullable(),
  logo: mediaSchema.nullable(),
  signboardPhoto: mediaSchema.nullable(),
  bannerImage: mediaSchema.nullable(),
  photos: z.array(mediaSchema),
  location: z.object({ lat: z.number(), lng: z.number() }).nullable(),
  addressLine: z.string().nullable(),
  landmark: z.string().nullable(),
  pincode: z.string().nullable(),
  timings: shopTimingsSchema.nullable(),
  whatsapp: z.string().nullable(),
  landline: z.string().nullable(),
  /** Instagram, Facebook, YouTube and LinkedIn links (PUT /shop/social). */
  social: shopSocialLinksSchema,
  planCode: z.enum(PLAN_CODES),
  /** The Delivery add-on is bought and not expired. Details: GET /shop/delivery. */
  deliveryAddonActive: z.boolean(),
  /** Customers can order: add-on active and delivery switched on. */
  deliveryLive: z.boolean(),
  /** Same as deliveryLive: only shops that take orders can list store items (S-06). */
  itemsEnabled: z.boolean(),
  followerCount: z.number().int(),
  statusCard: shopStatusCardSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OwnerShop = z.infer<typeof ownerShopSchema>;

// ─── Staff (S-18) ───────────────────────────────────────────────────

/**
 * A staff login is a shop-only account: login ID + password, no phone or
 * email. The login ID is "<username>@<shop slug>", e.g. "ravi@raj-textiles-4k2p".
 */
export const STAFF_USERNAME_MAX_LENGTH = 20;

/** Lower-case letters and digits, starting with a letter: "ravi", "anu2". */
export const staffUsernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    new RegExp(`^[a-z][a-z0-9]{1,${STAFF_USERNAME_MAX_LENGTH - 1}}$`),
    `Use 2–${STAFF_USERNAME_MAX_LENGTH} letters and numbers, starting with a letter`,
  );

export const addStaffSchema = z.object({
  /** Shown in the staff list and on redemptions and orders this person handles. */
  name: z.string().trim().min(1).max(80),
  /** Optional: made from the name when left out ("Ravi Kumar" → "ravi", "ravi2", …). */
  username: staffUsernameSchema.optional(),
});
export type AddStaffInput = z.input<typeof addStaffSchema>;

export const staffMemberSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  /** What the staff member types to log in. */
  loginId: z.string(),
  /** `disabled` while the shop's plan has no room for this login; re-enabled on upgrade. */
  status: z.enum(['active', 'disabled']),
  hasLoggedIn: z.boolean(),
  addedAt: z.iso.datetime(),
});
export type StaffMember = z.infer<typeof staffMemberSchema>;

/**
 * Returned once when a login is created or its password reset. Show the
 * password to the owner to hand over; it is never shown again, and the staff
 * member must change it at their first login.
 */
export const staffCredentialsSchema = z.object({
  staff: staffMemberSchema,
  temporaryPassword: z.string(),
});
export type StaffCredentials = z.infer<typeof staffCredentialsSchema>;

export const staffListSchema = z.object({
  staff: z.array(staffMemberSchema),
  limit: z.object({
    /** Staff logins the current plan allows. */
    max: z.number().int(),
    active: z.number().int(),
  }),
});
export type StaffList = z.infer<typeof staffListSchema>;
