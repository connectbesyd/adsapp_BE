import { z } from 'zod';
import { ShopStatus } from './enums.js';
import { IMAGE_CONTENT_TYPES, mediaKeySchema, mediaSchema, SHOP_LIMITS } from './shops.js';

/**
 * Reports (U-20a, U-33), the moderation queues (A-11 shops, A-11b events) and
 * the super admin's approval queue (A-15). Reports never pause, hide or
 * remove anything by themselves; a manager or above decides (rule 8).
 */

export const ReportReason = {
  FAKE_SHOP: 'fake_shop',
  /** Shop not at this location. */
  WRONG_LOCATION: 'wrong_location',
  /** Offer or coupon not honoured. */
  OFFER_NOT_HONOURED: 'offer_not_honoured',
  /** Banned or wrong items. */
  BANNED_ITEMS: 'banned_items',
  OFFENSIVE: 'offensive',
  DUPLICATE: 'duplicate',
  /** Events (U-33): spam. */
  SPAM: 'spam',
  /** Events: a fake or misleading event. */
  MISLEADING: 'misleading',
  /** Events: wrong place or date. */
  WRONG_PLACE_OR_DATE: 'wrong_place_or_date',
  /** Videos (U-27): someone else's video reposted without permission. */
  NOT_MY_VIDEO: 'not_my_video',
  /** Videos: copyright. */
  COPYRIGHT: 'copyright',
  /** Reel requests (CR-14): unsafe or illegal work. */
  UNSAFE_WORK: 'unsafe_work',
  /** Needs a note. */
  OTHER: 'other',
} as const;
export type ReportReason = (typeof ReportReason)[keyof typeof ReportReason];

export const ReportTargetType = {
  SHOP: 'shop',
  OFFER: 'offer',
  COUPON: 'coupon',
  ITEM: 'item',
  /** A local event (U-33); it has no shop. */
  EVENT: 'event',
  /** A video or reel (U-27); no shop, grouped by video (A-11a). */
  VIDEO: 'video',
  /** A shop's reel request (CR-14); creators only, carries the shop (A-11). */
  REEL_REQUEST: 'reel_request',
} as const;
export type ReportTargetType = (typeof ReportTargetType)[keyof typeof ReportTargetType];

/** The reasons each kind of report offers (U-20a for shop content, U-33 for events). */
export const REPORT_REASONS: Readonly<
  Record<'shop' | 'event' | 'video' | 'reel_request', readonly ReportReason[]>
> = {
  shop: [
    'fake_shop',
    'wrong_location',
    'offer_not_honoured',
    'banned_items',
    'offensive',
    'duplicate',
    'other',
  ],
  event: ['offensive', 'misleading', 'spam', 'wrong_place_or_date', 'other'],
  video: ['offensive', 'spam', 'wrong_location', 'not_my_video', 'copyright', 'other'],
  reel_request: ['misleading', 'spam', 'unsafe_work', 'other'],
};

export function reasonFits(target: ReportTargetType, reason: ReportReason): boolean {
  const group =
    target === 'event' || target === 'video' || target === 'reel_request' ? target : 'shop';
  return REPORT_REASONS[group].includes(reason);
}

export const REPORT_RULES = {
  /** One report per user per shop in this many days (events: one per user per event, ever). */
  COOLDOWN_DAYS: 30,
  /** Open reports from this many different users alert the managers (the target stays live). */
  ALERT_REPORTERS: 3,
  /** Dismissed reports (within the window) after which a user loses the report option. */
  FALSE_REPORTS_LIMIT: 3,
  FALSE_REPORTS_WINDOW_DAYS: 90,
} as const;

/** POST /reports (login needed). */
export const createReportSchema = z
  .object({
    targetType: z.enum(ReportTargetType),
    /** The shop, offer, coupon, item or event id. */
    targetId: z.uuid(),
    reason: z.enum(ReportReason),
    note: z.string().trim().max(500).nullish(),
    /** Key from POST /reports/uploads. */
    photo: mediaKeySchema.nullish(),
  })
  .refine((r) => r.reason !== 'other' || (r.note?.length ?? 0) >= 5, {
    message: 'Tell us what is wrong',
    path: ['note'],
  })
  .refine((r) => reasonFits(r.targetType, r.reason), {
    message: 'Pick one of the reasons offered',
    path: ['reason'],
  });
export type CreateReportInput = z.input<typeof createReportSchema>;

/** POST /reports/uploads: a pre-signed upload for the optional photo. */
export const reportUploadSchema = z.object({
  contentType: z.enum(IMAGE_CONTENT_TYPES),
  size: z.number().int().positive().max(SHOP_LIMITS.MAX_UPLOAD_BYTES),
});
export type ReportUploadInput = z.input<typeof reportUploadSchema>;

export const reportReceiptSchema = z.object({
  id: z.string(),
  /** "Thanks, our team will check." */
  message: z.string(),
});
export type ReportReceipt = z.infer<typeof reportReceiptSchema>;

// ─── Moderation queue (A-11) ────────────────────────────────────────

export const moderationQueueQuerySchema = z.object({
  /** open = shops with open reports (most reporters first); handled = recently resolved. */
  view: z.enum(['open', 'handled']).default('open'),
  /** 1-based. The queue is ranked by report counts, so it pages by number, not cursor. */
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ModerationQueueQuery = z.input<typeof moderationQueueQuerySchema>;

export const moderationReportSchema = z.object({
  id: z.string(),
  targetType: z.enum(ReportTargetType),
  targetId: z.string(),
  /** Offer title or item name, when the target still exists. */
  targetTitle: z.string().nullable(),
  reason: z.enum(ReportReason),
  note: z.string().nullable(),
  photo: mediaSchema.nullable(),
  status: z.enum(['open', 'dismissed', 'actioned']),
  resolutionNote: z.string().nullable(),
  reporter: z.object({ id: z.string(), name: z.string().nullable(), canReport: z.boolean() }),
  createdAt: z.iso.datetime(),
  handledAt: z.iso.datetime().nullable(),
});
export type ModerationReport = z.infer<typeof moderationReportSchema>;

export const moderationGroupSchema = z.object({
  shop: z.object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    status: z.enum(ShopStatus),
    statusReason: z.string().nullable(),
  }),
  openReports: z.number().int(),
  /** Different users with open reports. */
  reporters: z.number().int(),
  reasons: z.array(z.object({ reason: z.enum(ReportReason), count: z.number().int() })),
  lastReportAt: z.iso.datetime(),
  reports: z.array(moderationReportSchema),
});
export type ModerationGroup = z.infer<typeof moderationGroupSchema>;

export const moderationQueueSchema = z.object({
  groups: z.array(moderationGroupSchema),
  /** The next `page` to ask for; null on the last page. */
  nextPage: z.number().int().nullable(),
});
export type ModerationQueue = z.infer<typeof moderationQueueSchema>;

export const ModerationAction = {
  /** Nothing wrong: the reports are dismissed. */
  DISMISS: 'dismiss',
  /** Owner gets a warning; the shop stays live. */
  WARN: 'warn',
  /** Remove one offer or coupon, or hide one item (`content`). */
  REMOVE_CONTENT: 'remove_content',
  PAUSE: 'pause',
  SUSPEND: 'suspend',
  /** Reports dismissed and the shop live again, however it was paused. */
  RESTORE: 'restore',
} as const;
export type ModerationAction = (typeof ModerationAction)[keyof typeof ModerationAction];

/** POST /admin/moderation/shops/:shopId/resolve */
export const moderationResolveSchema = z
  .object({
    action: z.enum(ModerationAction),
    /** Shown to the owner (and in the activity log); reporters get a short outcome. */
    note: z.string().trim().min(3).max(500),
    /** Which open reports this settles; default all open reports of the shop. */
    reportIds: z.array(z.uuid()).min(1).max(100).optional(),
    /** For remove_content. */
    content: z.object({ type: z.enum(['offer', 'coupon', 'item']), id: z.uuid() }).optional(),
  })
  .refine((r) => r.action !== 'remove_content' || r.content !== undefined, {
    message: 'Pick the offer, coupon or item to remove',
    path: ['content'],
  });
export type ModerationResolveInput = z.input<typeof moderationResolveSchema>;

export const moderationResultSchema = z.object({
  status: z.enum(['done', 'requested']),
  /** Support asked to remove content: an approval request for the super admin. */
  approvalId: z.string().nullable(),
  reportsResolved: z.number().int(),
  shopStatus: z.enum(ShopStatus),
});
export type ModerationResult = z.infer<typeof moderationResultSchema>;

// ─── Event moderation (A-11b) ───────────────────────────────────────

export const eventModerationGroupSchema = z.object({
  event: z.object({
    id: z.string(),
    title: z.string(),
    placeName: z.string(),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    state: z.enum(['draft', 'live', 'paused', 'ended', 'removed']),
    statusReason: z.string().nullable(),
    images: z.array(mediaSchema),
    likeCount: z.number().int(),
    poster: z.object({ id: z.string(), name: z.string().nullable(), canPostEvents: z.boolean() }),
  }),
  openReports: z.number().int(),
  /** Different users with open reports. */
  reporters: z.number().int(),
  reasons: z.array(z.object({ reason: z.enum(ReportReason), count: z.number().int() })),
  lastReportAt: z.iso.datetime(),
  reports: z.array(moderationReportSchema),
});
export type EventModerationGroup = z.infer<typeof eventModerationGroupSchema>;

export const eventModerationQueueSchema = z.object({
  events: z.array(eventModerationGroupSchema),
  /** The next `page` to ask for; null on the last page. */
  nextPage: z.number().int().nullable(),
});
export type EventModerationQueue = z.infer<typeof eventModerationQueueSchema>;

export const EventModerationAction = {
  /** Nothing wrong: the reports are dismissed and the event stays as it is. */
  DISMISS: 'dismiss',
  /** Hidden from the feed until a manager restores it; the end date doesn't move, no refund. */
  PAUSE: 'pause',
  /** A paused event goes live again; its reports are dismissed. */
  RESTORE: 'restore',
  /** Taken down for good; no refund. */
  REMOVE: 'remove',
} as const;
export type EventModerationAction =
  (typeof EventModerationAction)[keyof typeof EventModerationAction];

/** POST /admin/moderation/events/:eventId/resolve */
export const eventModerationResolveSchema = z.object({
  action: z.enum(EventModerationAction),
  /** Shown to the poster (and in the activity log); reporters get a short outcome. */
  note: z.string().trim().min(3).max(500),
  /** Which open reports this settles; default all open reports of the event. */
  reportIds: z.array(z.uuid()).min(1).max(100).optional(),
  /** Also stop the poster from posting events (with pause or remove). */
  blockPoster: z.boolean().default(false),
});
export type EventModerationResolveInput = z.input<typeof eventModerationResolveSchema>;

export const eventModerationResultSchema = z.object({
  status: z.enum(['done', 'requested']),
  /** Support asked to pause or remove: an approval request for the super admin. */
  approvalId: z.string().nullable(),
  reportsResolved: z.number().int(),
  eventState: z.enum(['draft', 'live', 'paused', 'ended', 'removed']),
});
export type EventModerationResult = z.infer<typeof eventModerationResultSchema>;

// ─── Approval requests (A-15) ───────────────────────────────────────

export const ApprovalType = {
  REFUND: 'refund',
  REMOVE_CONTENT: 'remove_content',
  EXTEND_SUBSCRIPTION: 'extend_subscription',
  CANCEL_SUBSCRIPTION: 'cancel_subscription',
} as const;
export type ApprovalType = (typeof ApprovalType)[keyof typeof ApprovalType];

export const approvalQuerySchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected']).default('pending'),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ApprovalQuery = z.input<typeof approvalQuerySchema>;

export const approvalSchema = z.object({
  id: z.string(),
  type: z.enum(ApprovalType),
  status: z.enum(['pending', 'approved', 'rejected']),
  targetType: z.string(),
  targetId: z.string(),
  /** What will happen, e.g. { amount: 49900 } for a refund. */
  payload: z.unknown(),
  reason: z.string(),
  requestedBy: z.object({ id: z.string(), name: z.string().nullable(), role: z.string() }),
  decidedBy: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  decisionNote: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type Approval = z.infer<typeof approvalSchema>;

export const approvalListSchema = z.object({
  approvals: z.array(approvalSchema),
  nextCursor: z.string().nullable(),
});
export type ApprovalList = z.infer<typeof approvalListSchema>;

export const approvalDecisionSchema = z.object({
  note: z.string().trim().max(300).nullish(),
});
export type ApprovalDecisionInput = z.input<typeof approvalDecisionSchema>;
