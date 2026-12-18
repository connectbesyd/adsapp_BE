import { z } from 'zod';
import { pincodeSchema, placeRefSchema } from './places.js';
import { IMAGE_CONTENT_TYPES, SHOP_LIMITS } from './shops.js';
import { indiaClock } from './time.js';
import { youtubeHandle } from './videos.js';

/**
 * The creator programme (PRD §9a, CR-01 – CR-18). A creator is an approval on
 * an end user's account, not a separate login. A manager approves each one from
 * their YouTube Studio screenshots and public channel; on approval they get a
 * creator code (`ADHI-25-W`) and a Creator dashboard. Only approved creators
 * post reels, from their own channel. Each new user who joins with the code
 * gets coins and gives the creator a point; points rank reels nearby.
 */

export const CREATOR_LIMITS = {
  BIO_MAX: 300,
  CATEGORIES_MAX: 3,
  SCREENSHOTS_MIN: 1,
  SCREENSHOTS_MAX: 3,
  REASON_MAX: 300,
  /** Signed screenshot links for managers, seconds. */
  SCREENSHOT_LINK_SECONDS: 300,
} as const;

// ─── Codes (CR-06) ──────────────────────────────────────────────────

const DAY_LETTERS = {
  mon: 'M',
  tue: 'T',
  wed: 'W',
  thu: 'T',
  fri: 'F',
  sat: 'S',
  sun: 'S',
} as const;

/** First letter of the weekday in India time (M, T, W, T, F, S, S). */
export function codeDayLetter(at: Date): string {
  return DAY_LETTERS[indiaClock(at).day];
}

/**
 * The name part: the first word of the creator's name, letters A–Z only,
 * upper case, cut to 8; under 3 letters → the channel handle's letters.
 */
export function codeNamePart(name: string | null, channelHandle: string): string {
  const fromName = (name ?? '')
    .trim()
    .split(/\s+/)[0]!
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
  const part = fromName.length >= 3 ? fromName : channelHandle.toUpperCase().replace(/[^A-Z]/g, '');
  return part.slice(0, 8).padEnd(3, 'X');
}

/** "ADHI-25-W". */
export function formatCreatorCode(namePart: string, number: number, dayLetter: string): string {
  return `${namePart}-${number}-${dayLetter}`;
}

/** How codes are compared: upper case, no spaces or hyphens ("adhi 25-w" → "ADHI25W"). */
export function normaliseCreatorCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '');
}

export const creatorNamePartSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3,8}$/, '3 to 8 letters A–Z');

// ─── Applying (CR-01) ───────────────────────────────────────────────

/** POST /me/creator/uploads: a private pre-signed PUT for one YouTube Studio screenshot. */
export const creatorUploadSchema = z.object({
  contentType: z.enum(IMAGE_CONTENT_TYPES),
  size: z.number().int().positive().max(SHOP_LIMITS.MAX_UPLOAD_BYTES),
});
export type CreatorUploadInput = z.input<typeof creatorUploadSchema>;

const channelUrl = z
  .string()
  .trim()
  .max(200)
  .refine((v) => youtubeHandle(v) !== null, {
    message: 'Paste your channel link, like youtube.com/@yourname',
  });
const categoryIds = z
  .array(z.uuid())
  .min(1)
  .max(CREATOR_LIMITS.CATEGORIES_MAX)
  .refine((ids) => new Set(ids).size === ids.length, { message: 'Pick each category once' });
const bio = z.string().trim().min(10).max(CREATOR_LIMITS.BIO_MAX);

/** POST /me/creator/application. */
export const creatorApplicationInputSchema = z.object({
  channelUrl,
  subscribers: z.number().int().min(0).max(1_000_000_000),
  /** 1 to 3 keys from POST /me/creator/uploads. */
  screenshots: z
    .array(z.string().min(1).max(300))
    .min(CREATOR_LIMITS.SCREENSHOTS_MIN)
    .max(CREATOR_LIMITS.SCREENSHOTS_MAX),
  /** Home pincode (India Post directory): the creator is ranked within its district. */
  homePincode: pincodeSchema,
  categoryIds,
  bio,
  consent: z.literal(true, { message: 'Accept the creator terms' }),
});
export type CreatorApplicationInput = z.input<typeof creatorApplicationInputSchema>;

/** PUT /creator/profile. The channel changes only through support. */
export const updateCreatorProfileSchema = z.object({
  homePincode: pincodeSchema,
  categoryIds,
  bio,
});
export type UpdateCreatorProfileInput = z.input<typeof updateCreatorProfileSchema>;

export const CreatorState = {
  NONE: 'none',
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  REVOKED: 'revoked',
  BLOCKED: 'blocked',
} as const;
export type CreatorState = (typeof CreatorState)[keyof typeof CreatorState];

const iso = z.iso.datetime();
const ref = z.object({ id: z.string(), name: z.string() });

export const creatorApplicationSchema = z.object({
  id: z.string(),
  channelHandle: z.string(),
  channelUrl: z.string(),
  subscribers: z.number().int(),
  home: placeRefSchema.nullable(),
  categories: z.array(ref),
  bio: z.string(),
  status: z.enum(['pending', 'approved', 'rejected', 'withdrawn']),
  rejectReason: z.string().nullable(),
  createdAt: iso,
  reviewedAt: iso.nullable(),
});
export type CreatorApplication = z.infer<typeof creatorApplicationSchema>;

/** GET /me/creator: where the user stands in the programme. */
export const myCreatorSchema = z.object({
  /** The programme is open (setting `creatorsEnabled`). */
  enabled: z.boolean(),
  state: z.enum(CreatorState),
  minSubscribers: z.number().int(),
  application: creatorApplicationSchema.nullable(),
  /** After a rejection: when they can apply again. */
  reapplyAt: iso.nullable(),
});
export type MyCreator = z.infer<typeof myCreatorSchema>;

// ─── Dashboard (CR-03) ──────────────────────────────────────────────

export const creatorDashboardQuerySchema = z.object({
  days: z.coerce
    .number()
    .refine((d) => [7, 30, 90].includes(d), { message: '7, 30 or 90' })
    .default(30),
});

export const creatorDashboardSchema = z.object({
  profile: z.object({
    id: z.string(),
    name: z.string(),
    channelHandle: z.string(),
    channelUrl: z.string(),
    bio: z.string(),
    home: placeRefSchema.nullable(),
    categories: z.array(ref),
    approvedAt: iso,
  }),
  /**
   * The creator's code; null only before one is issued. Shown even while user codes are
   * closed, because shops can type it as their referral code any time (18 Dec 2026).
   */
  code: z
    .object({
      code: z.string(),
      /** adsapp.in/c/<code> */
      link: z.string(),
      active: z.boolean(),
      /** New users can join with it (setting `creatorCodesEnabled`); false = shops only for now. */
      usersOpen: z.boolean(),
    })
    .nullable(),
  /** New users who joined with the code and got their coins, last `pointsWindowDays` days. */
  points: z.number().int(),
  /**
   * Position among active creators whose home is in the same district, by
   * points (ties share it). Null until the creator sets a home pincode.
   */
  rank: z
    .object({ position: z.number().int(), of: z.number().int(), district: z.string() })
    .nullable(),
  signups: z.object({
    today: z.number().int(),
    last30Days: z.number().int(),
    total: z.number().int(),
    /** Used the code but haven't verified a phone yet: no coins or point until they do. */
    waiting: z.number().int(),
  }),
  /**
   * Shops created with one of the creator's codes as their referral code (18 Dec 2026).
   * They bring no coins or points; `live` = those shops open to customers now.
   */
  shops: z.object({
    today: z.number().int(),
    last30Days: z.number().int(),
    total: z.number().int(),
    live: z.number().int(),
  }),
  /**
   * Per India day for the chosen period, oldest first: `count` = user sign-ups with the code
   * (credited), `shops` = shops created with it.
   */
  series: z.array(z.object({ date: z.string(), count: z.number().int(), shops: z.number().int() })),
  liveReels: z.number().int(),
});
export type CreatorDashboard = z.infer<typeof creatorDashboardSchema>;

/** GET /creators/:id: the public creator page (CR-04). */
export const publicCreatorSchema = z.object({
  id: z.string(),
  name: z.string(),
  channelHandle: z.string(),
  channelUrl: z.string(),
  bio: z.string(),
  home: placeRefSchema.nullable(),
  categories: z.array(ref),
});
export type PublicCreator = z.infer<typeof publicCreatorSchema>;

// ─── Admin (CR-15, CR-16) ───────────────────────────────────────────

export const adminApplicationQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'withdrawn']).default('pending'),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const adminApplicationSchema = creatorApplicationSchema.extend({
  user: z.object({ id: z.string(), name: z.string().nullable(), phone: z.string().nullable() }),
});
export type AdminApplication = z.infer<typeof adminApplicationSchema>;

export const adminApplicationPageSchema = z.object({
  items: z.array(adminApplicationSchema),
  nextCursor: z.string().nullable(),
});
export type AdminApplicationPage = z.infer<typeof adminApplicationPageSchema>;

export const adminApplicationDetailSchema = adminApplicationSchema.extend({
  /** Short-lived signed links (5 minutes); empty once deleted after the decision. */
  screenshots: z.array(z.string()),
  /** The name part the code would get; the manager may change it on approve. */
  proposedNamePart: z.string(),
  minSubscribers: z.number().int(),
});
export type AdminApplicationDetail = z.infer<typeof adminApplicationDetailSchema>;

export const approveCreatorSchema = z.object({ namePart: creatorNamePartSchema.optional() });
export type ApproveCreatorInput = z.input<typeof approveCreatorSchema>;

export const creatorReasonSchema = z.object({
  reason: z.string().trim().min(3).max(CREATOR_LIMITS.REASON_MAX),
});
export type CreatorReasonInput = z.input<typeof creatorReasonSchema>;

export const adminCreatorQuerySchema = z.object({
  status: z.enum(['active', 'revoked', 'blocked']).optional(),
  /** Home district, any case (e.g. "Ernakulam"). */
  district: z.string().trim().min(2).max(60).optional(),
  q: z.string().trim().min(2).max(60).optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const adminCreatorSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  channelHandle: z.string().nullable(),
  channelUrl: z.string().nullable(),
  home: placeRefSchema.nullable(),
  status: z.enum(['active', 'revoked', 'blocked', 'deleted']),
  approvedAt: iso,
  code: z
    .object({ id: z.string(), code: z.string(), status: z.enum(['active', 'off', 'replaced']) })
    .nullable(),
  points: z.number().int(),
  signups7Days: z.number().int(),
  signups30Days: z.number().int(),
  liveReels: z.number().int(),
});
export type AdminCreator = z.infer<typeof adminCreatorSchema>;

export const adminCreatorPageSchema = z.object({
  items: z.array(adminCreatorSchema),
  nextCursor: z.string().nullable(),
});
export type AdminCreatorPage = z.infer<typeof adminCreatorPageSchema>;
