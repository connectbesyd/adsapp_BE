import { z } from 'zod';
import { emailSchema, phoneSchema } from './auth';
import { ShopStatus } from './enums';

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
  ORDERS: 5,
} as const;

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
} as const;
export type ShopMediaKind = (typeof ShopMediaKind)[keyof typeof ShopMediaKind];

export const IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** A storage key returned by POST /shop/uploads. */
const mediaKey = z.string().min(1).max(300);

export const shopUploadSchema = z.object({
  kind: z.enum(ShopMediaKind),
  contentType: z.enum(IMAGE_CONTENT_TYPES),
  /** File size in bytes; the upload must send exactly this many bytes. */
  size: z.number().int().positive().max(SHOP_LIMITS.MAX_UPLOAD_BYTES),
});
export type ShopUploadInput = z.input<typeof shopUploadSchema>;

export const uploadTicketSchema = z.object({
  /** Save this key in the shop field once the PUT succeeds. */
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

/** Step 2 — the area is assigned on the server from the pin. */
export const shopLocationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  addressLine: z.string().trim().min(5).max(200),
  landmark: z.string().trim().max(100).nullish(),
  pincode: z
    .string()
    .trim()
    .regex(/^[1-9]\d{5}$/, 'Enter a 6-digit PIN code')
    .nullish(),
});
export type ShopLocationInput = z.input<typeof shopLocationSchema>;

/** Step 3 — the shop-front photo with the name board is required. */
export const shopPhotosSchema = z.object({
  signboardPhoto: mediaKey,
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

const paise = z.number().int().nonnegative().max(10_000_000);

/**
 * Step 5 — saved on any plan; they take effect only on a paid plan, and home
 * delivery only with the Delivery add-on (checked by the orders module).
 */
export const shopOrdersSchema = z
  .object({
    pickupEnabled: z.boolean(),
    deliveryEnabled: z.boolean(),
    deliveryRadiusM: z.number().int().min(500).max(SHOP_LIMITS.MAX_DELIVERY_RADIUS_M).nullish(),
    deliveryFee: paise.nullish(),
    minOrderValue: paise.nullish(),
  })
  .refine((o) => !o.deliveryEnabled || o.deliveryRadiusM != null, {
    message: 'Set a delivery radius to turn on delivery',
    path: ['deliveryRadiusM'],
  });
export type ShopOrdersInput = z.input<typeof shopOrdersSchema>;

/** Step 6 — "Publish my shop". */
export const publishShopSchema = z.object({
  acceptTerms: z.literal(true, 'Accept the shop terms to publish'),
});

// ─── Responses ──────────────────────────────────────────────────────

export const mediaSchema = z.object({ key: z.string(), url: z.string() });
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
  SIGNBOARD_PHOTO: 'signboardPhoto',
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
  area: z.object({ id: z.string(), name: z.string() }).nullable(),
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
  pickupEnabled: z.boolean(),
  deliveryEnabled: z.boolean(),
  deliveryRadiusM: z.number().int().nullable(),
  deliveryFee: z.number().int().nullable(),
  minOrderValue: z.number().int().nullable(),
  planCode: z.enum(['free', 'basic', 'premium']),
  followerCount: z.number().int(),
  statusCard: shopStatusCardSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type OwnerShop = z.infer<typeof ownerShopSchema>;

// ─── Staff (S-18) ───────────────────────────────────────────────────

/** The staff member logs in with this phone or email by OTP. */
export const addStaffSchema = z
  .object({
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    name: z.string().trim().min(1).max(80).optional(),
  })
  .refine((s) => s.phone !== undefined || s.email !== undefined, {
    message: 'Enter a phone number or an email address',
    path: ['phone'],
  });
export type AddStaffInput = z.input<typeof addStaffSchema>;

export const staffMemberSchema = z.object({
  id: z.string(),
  userId: z.string(),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  /** `disabled` while the shop's plan has no room for this login; re-enabled on upgrade. */
  status: z.enum(['active', 'disabled']),
  hasLoggedIn: z.boolean(),
  addedAt: z.iso.datetime(),
});
export type StaffMember = z.infer<typeof staffMemberSchema>;

export const staffListSchema = z.object({
  staff: z.array(staffMemberSchema),
  limit: z.object({
    /** Staff logins the current plan allows. */
    max: z.number().int(),
    active: z.number().int(),
  }),
});
export type StaffList = z.infer<typeof staffListSchema>;
