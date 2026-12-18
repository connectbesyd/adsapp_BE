import { z } from 'zod';
import type { PlanCode } from './plans.js';
import { mediaKeySchema, mediaSchema } from './shops.js';

/**
 * Area banners (U-04, S-05): only for shops on a **Premium** package, at most
 * the package's `maxBanners` at a time (admin-set, default 3). The owner makes
 * a banner from a 1600 × 600 image, optionally opening one of the shop's
 * offers, for up to `BANNER_LIMITS.MAX_DAYS` days. Every new or edited banner
 * waits for a manager's review before it shows.
 */
export const BANNER_LIMITS = {
  /** Longest a banner can run, start to end. */
  MAX_DAYS: 30,
  /** Image size the web app asks for (PRD §9 "Area banner"); not checked on the server. */
  WIDTH: 1600,
  HEIGHT: 600,
} as const;

/** Banners a package allows: its `maxBanners` on a Premium level, else 0. */
export function bannerLimitFor(planCode: PlanCode, maxBanners: number): number {
  return planCode === 'premium' ? maxBanners : 0;
}

/** Values of the `banner_status` database enum. */
export const BannerStatus = {
  /** Before 18 Dec 2026: waiting for a manager. Banners now go live without review; none are left. */
  PENDING_REVIEW: 'pending_review',
  /** Shows between `startsAt` and `endsAt` (set when the owner saves it, no review). */
  ACTIVE: 'active',
  /** Paused by Adsapp; a manager can restore it. */
  PAUSED: 'paused',
  /** Before 18 Dec 2026: not approved; editing it makes it live. */
  REJECTED: 'rejected',
  /** Removed by Adsapp, for good. */
  REMOVED: 'removed',
} as const;
export type BannerStatus = (typeof BannerStatus)[keyof typeof BannerStatus];

/** What the owner sees: the status, plus `scheduled` / `ended` from the dates. */
export const BannerState = {
  ...BannerStatus,
  /** Live, starts later. */
  SCHEDULED: 'scheduled',
  /** Past its end date (or ended by the owner). */
  ENDED: 'ended',
} as const;
export type BannerState = (typeof BannerState)[keyof typeof BannerState];

export function bannerState(
  b: { status: BannerStatus; startsAt: Date; endsAt: Date },
  now = new Date(),
): BannerState {
  if (b.status === 'removed') return 'removed';
  if (b.endsAt <= now) return 'ended';
  if (b.status === 'active' && b.startsAt > now) return 'scheduled';
  return b.status;
}

/** Statuses that take one of the package's banner slots (while not ended). */
export const BANNER_SLOT_STATUSES = ['pending_review', 'active', 'paused'] as const;

/** The owner can edit only these; a saved edit shows at once. */
export const BANNER_EDITABLE_STATUSES = ['pending_review', 'active', 'rejected'] as const;

/** Moves a manager can make (A-11c): from → to. approve/reject only for banners left from before 18 Dec 2026. */
export const BANNER_ACTIONS = {
  approve: { from: ['pending_review'], to: 'active' },
  reject: { from: ['pending_review'], to: 'rejected' },
  pause: { from: ['active'], to: 'paused' },
  restore: { from: ['paused'], to: 'active' },
  remove: { from: ['pending_review', 'active', 'paused', 'rejected'], to: 'removed' },
} as const satisfies Record<string, { from: readonly BannerStatus[]; to: BannerStatus }>;
export type BannerAction = keyof typeof BANNER_ACTIONS;

const dateTime = z.iso.datetime({ offset: true }).transform((v) => new Date(v));

/** Body of POST /shop/banners and PUT /shop/banners/:id. */
export const bannerInputSchema = z
  .object({
    /** Key from POST /shop/uploads with kind `area_banner` (1600 × 600). */
    image: mediaKeySchema,
    /** One of the shop's offers the banner opens; null opens the shop page. */
    offerId: z.uuid().nullish(),
    startsAt: dateTime,
    endsAt: dateTime,
  })
  .superRefine((b, ctx) => {
    const need = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (b.endsAt <= b.startsAt) need('endsAt', 'The end must be after the start');
    if (b.endsAt.getTime() - b.startsAt.getTime() > BANNER_LIMITS.MAX_DAYS * 86_400_000) {
      need('endsAt', `A banner can run for at most ${BANNER_LIMITS.MAX_DAYS} days`);
    }
  });
export type BannerInput = z.input<typeof bannerInputSchema>;

const bannerOfferSchema = z.object({ id: z.string(), title: z.string() });

/** A banner as its shop sees it. */
export const ownerBannerSchema = z.object({
  id: z.string(),
  image: mediaSchema,
  /** The offer it opens; null opens the shop page. */
  offer: bannerOfferSchema.nullable(),
  startsAt: z.string(),
  endsAt: z.string(),
  status: z.enum(BannerStatus),
  state: z.enum(BannerState),
  /** Why it was rejected, paused or removed. */
  statusReason: z.string().nullable(),
  reviewedAt: z.string().nullable(),
  createdAt: z.string(),
});
export type OwnerBanner = z.infer<typeof ownerBannerSchema>;

/** GET /shop/banners. */
export const ownerBannerListSchema = z.object({
  banners: z.array(ownerBannerSchema),
  /** Banners in use (waiting, showing or paused, not ended) and the package's limit (0 unless Premium). */
  usage: z.object({ used: z.number().int(), limit: z.number().int() }),
});
export type OwnerBannerList = z.infer<typeof ownerBannerListSchema>;

/** GET /admin/banners. */
export const adminBannerQuerySchema = z.object({
  /** Default: live banners, newest first (no review since 18 Dec 2026). `pending_review`: oldest first. */
  status: z.enum(BannerStatus).default('active'),
  shopId: z.uuid().optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminBannerQuery = z.input<typeof adminBannerQuerySchema>;

export const adminBannerSchema = ownerBannerSchema.extend({
  shop: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.string(),
    /** The shop's package now; a banner shows only while it is a Premium one. */
    packageName: z.string(),
    premium: z.boolean(),
  }),
  reviewedBy: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
});
export type AdminBanner = z.infer<typeof adminBannerSchema>;

export const adminBannerPageSchema = z.object({
  items: z.array(adminBannerSchema),
  nextCursor: z.string().nullable(),
});
export type AdminBannerPage = z.infer<typeof adminBannerPageSchema>;

/** POST /admin/banners/:id/action. A reason is required except to approve or restore. */
export const bannerActionSchema = z
  .object({
    action: z.enum(Object.keys(BANNER_ACTIONS) as [BannerAction, ...BannerAction[]]),
    reason: z.string().trim().min(3).max(300).nullish(),
  })
  .superRefine((a, ctx) => {
    if (a.action !== 'approve' && a.action !== 'restore' && !a.reason) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: 'Give a reason' });
    }
  });
export type BannerActionInput = z.input<typeof bannerActionSchema>;
