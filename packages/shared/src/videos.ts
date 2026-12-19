import { z } from 'zod';
import { RADII_KM, DEFAULT_RADIUS_KM, BROWSE_MAX_PAGES } from './browse.js';

/**
 * Videos (U-24 – U-27, S-20, A-11a). Adsapp never hosts video files: only
 * YouTube Shorts links. The server takes the 11-character video id, checks it
 * with YouTube oEmbed (public and embeddable) and keeps the id, title,
 * thumbnail and channel, never YouTube's HTML. The web app builds the
 * `youtube-nocookie.com/embed/<id>` player itself, loaded only on tap.
 *
 * With the creator programme on (`creatorsEnabled`), only approved creators
 * post reels, from their own channel; shops post shop videos from the
 * dashboard (S-20), limited by the plan.
 */

export const VIDEO_LIMITS = {
  CAPTION_MAX: 200,
  PLACE_NAME_MAX: 80,
  /** Anti-abuse only: posts per account per hour (there is no daily cap). */
  POSTS_PER_HOUR: 20,
  /** Reels of one creator in each page of the Popular feed (setting `reelsPerCreatorPerPage`). */
  PER_CREATOR_PER_PAGE: 2,
} as const;

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * The YouTube video id of a `youtube.com/shorts/<id>`, `youtube.com/watch?v=<id>`
 * or `youtu.be/<id>` link (www., m. and music. hosts too); null for anything else.
 */
export function youtubeVideoId(link: string): string | null {
  const m =
    /^(?:https?:\/\/)?(?:(?:www|m|music)\.)?(?:youtube\.com\/(?:shorts\/([A-Za-z0-9_-]{11})(?:[/?#&].*)?|watch\?(?:.*&)?v=([A-Za-z0-9_-]{11})(?:[&#].*)?)|youtu\.be\/([A-Za-z0-9_-]{11})(?:[/?#].*)?)$/i.exec(
      link.trim(),
    );
  const id = m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
  return id && VIDEO_ID.test(id) ? id : null;
}

/** "@handle" (lower case) from a channel link `youtube.com/@Handle…`; null otherwise. */
export function youtubeHandle(link: string | null | undefined): string | null {
  if (!link) return null;
  const match =
    /^(?:https?:\/\/)?(?:www\.|m\.)?youtube\.com\/(@[A-Za-z0-9._-]{3,30})(?:[/?#].*)?$/i.exec(
      link.trim(),
    );
  return match ? match[1]!.toLowerCase() : null;
}

export const VideoStatus = {
  LIVE: 'live',
  /** Hidden by a manager until restored (A-11a). */
  HIDDEN: 'hidden',
  /** Removed by a manager. */
  REMOVED: 'removed',
  /** YouTube no longer serves it (daily check). */
  UNAVAILABLE: 'unavailable',
} as const;
export type VideoStatus = (typeof VideoStatus)[keyof typeof VideoStatus];

const youtubeLink = z
  .string()
  .trim()
  .min(10)
  .max(300)
  .refine((v) => youtubeVideoId(v) !== null, { message: 'Paste a YouTube Shorts link' });
const caption = z.string().trim().max(VIDEO_LIMITS.CAPTION_MAX);
const location = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});
const placeName = z.string().trim().min(2).max(VIDEO_LIMITS.PLACE_NAME_MAX);

/** POST /videos/preview: check a link before posting. */
export const videoPreviewInputSchema = z.object({ url: youtubeLink });

export const videoPreviewSchema = z.object({
  youtubeId: z.string(),
  title: z.string(),
  thumbnailUrl: z.string().nullable(),
  channelName: z.string(),
  /** "@handle" of the channel, when YouTube gives it. */
  channelHandle: z.string().nullable(),
});
export type VideoPreview = z.infer<typeof videoPreviewSchema>;

/** POST /videos: a creator's reel (or, before the programme, any user's video). */
export const videoInputSchema = z.object({
  url: youtubeLink,
  /** Where the video was made: GPS, place search or map pin, inside an active area. */
  location,
  placeName,
  /** Optional tag of a live shop on Adsapp. */
  shopId: z.uuid().nullish(),
  caption: caption.nullish(),
  /** The creator was paid or given anything for it (creator terms). */
  paidPartnership: z.boolean().default(false),
});
export type VideoInput = z.input<typeof videoInputSchema>;

/** PUT /videos/:id: everything but the link. */
export const videoUpdateSchema = videoInputSchema.omit({ url: true });
export type VideoUpdateInput = z.input<typeof videoUpdateSchema>;

/** POST /shop/videos (S-20): placed at the shop's pin, tagged to the shop. */
export const shopVideoInputSchema = z.object({ url: youtubeLink, caption: caption.nullish() });
export type ShopVideoInput = z.input<typeof shopVideoInputSchema>;

/** PATCH /shop/videos/:id: the caption, or hide/show on the shop page and feed. */
export const shopVideoUpdateSchema = z
  .object({ caption: caption.nullable(), hidden: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to change' });
export type ShopVideoUpdateInput = z.input<typeof shopVideoUpdateSchema>;

/** GET /browse/videos (U-24). Default order: popular when creator codes are on, else nearest. */
export const videoFeedQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce
    .number()
    .refine((r) => (RADII_KM as readonly number[]).includes(r), {
      message: 'Radius must be 1, 3, 5, 10, 20 or 30 km',
    })
    .default(DEFAULT_RADIUS_KM),
  sort: z.enum(['popular', 'distance', 'newest']).optional(),
  page: z.coerce.number().int().min(1).max(BROWSE_MAX_PAGES).default(1),
});
export type VideoFeedQuery = z.output<typeof videoFeedQuerySchema>;

const latLng = z.object({ lat: z.number(), lng: z.number() });
const shopRef = z.object({ id: z.string(), slug: z.string(), name: z.string() });

export const videoCardSchema = z.object({
  id: z.string(),
  youtubeId: z.string(),
  title: z.string(),
  thumbnailUrl: z.string().nullable(),
  channelName: z.string(),
  caption: z.string().nullable(),
  placeName: z.string(),
  location: latLng,
  /** Metres from the searched point; 0 where no point was sent. */
  distanceM: z.number().int(),
  postedAt: z.iso.datetime(),
  /** Posted from the shop dashboard (S-20). */
  byShop: z.boolean(),
  /** The approved creator who posted it, with the Creator badge (CR-04); null otherwise. */
  creator: z.object({ id: z.string(), name: z.string(), channelHandle: z.string() }).nullable(),
  /** Tagged shop, only while it is live. */
  shop: shopRef.nullable(),
  /** Show "Paid partnership · <shop>" (CR-04). */
  paidPartnership: z.boolean(),
});
export type VideoCard = z.infer<typeof videoCardSchema>;

export const videoFeedPageSchema = z.object({
  items: z.array(videoCardSchema),
  page: z.number().int(),
  hasMore: z.boolean(),
  sort: z.enum(['popular', 'distance', 'newest']),
});
export type VideoFeedPage = z.infer<typeof videoFeedPageSchema>;

export const videoListSchema = z.object({ items: z.array(videoCardSchema) });
export type VideoList = z.infer<typeof videoListSchema>;

/** The poster's own video (U-26, S-20), with its status. */
export const myVideoSchema = videoCardSchema.extend({
  status: z.enum(VideoStatus),
  statusReason: z.string().nullable(),
  /** Shop videos: hidden by the owner. */
  hiddenByOwner: z.boolean(),
});
export type MyVideo = z.infer<typeof myVideoSchema>;

export const myVideoListSchema = z.object({
  items: z.array(myVideoSchema),
  /** May post now (creator programme rules); otherwise why not. */
  canPost: z.boolean(),
  reason: z.enum(['creator_required', 'blocked']).nullable(),
});
export type MyVideoList = z.infer<typeof myVideoListSchema>;

export const shopVideoListSchema = z.object({
  items: z.array(myVideoSchema),
  /** Live shop videos against the plan limit. */
  used: z.number().int(),
  limit: z.number().int(),
});
export type ShopVideoList = z.infer<typeof shopVideoListSchema>;

// ─── Moderation (A-11a) ─────────────────────────────────────────────

export const adminVideoQuerySchema = z.object({
  /** open = videos with open reports, most reported first. */
  view: z.enum(['open', 'all']).default('open'),
  status: z.enum(VideoStatus).optional(),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AdminVideoQuery = z.input<typeof adminVideoQuerySchema>;

export const adminVideoSchema = myVideoSchema.extend({
  poster: z.object({ id: z.string(), name: z.string().nullable(), canPostVideos: z.boolean() }),
  openReports: z.number().int(),
  reporters: z.number().int(),
  reasons: z.record(z.string(), z.number().int()),
});
export type AdminVideo = z.infer<typeof adminVideoSchema>;

export const adminVideoPageSchema = z.object({
  items: z.array(adminVideoSchema),
  nextCursor: z.string().nullable(),
});
export type AdminVideoPage = z.infer<typeof adminVideoPageSchema>;

export const adminVideoDetailSchema = adminVideoSchema.extend({
  reports: z.array(
    z.object({
      id: z.string(),
      reason: z.string(),
      note: z.string().nullable(),
      status: z.string(),
      reporter: z.object({ id: z.string(), name: z.string().nullable() }),
      createdAt: z.iso.datetime(),
    }),
  ),
});
export type AdminVideoDetail = z.infer<typeof adminVideoDetailSchema>;

/** POST /admin/moderation/videos/:id/action. Every action needs a reason (logged, told). */
export const videoActionSchema = z.object({
  action: z.enum(['dismiss', 'hide', 'restore', 'remove', 'block_poster', 'unblock_poster']),
  reason: z.string().trim().min(3).max(300),
});
export type VideoActionInput = z.input<typeof videoActionSchema>;

/** PUT /admin/moderation/videos/:id: correct the place or the shop tag. */
export const videoCorrectionSchema = z.object({
  location,
  placeName,
  shopId: z.uuid().nullable(),
  reason: z.string().trim().min(3).max(300),
});
export type VideoCorrectionInput = z.input<typeof videoCorrectionSchema>;
