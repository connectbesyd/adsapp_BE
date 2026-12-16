import { z } from 'zod';
import { type Media, mediaKeySchema, ShopMediaKind } from './shops.js';

/**
 * Uploaded photos (shop images, item and offer photos, banners, events, reel
 * requests, report photos).
 *
 * 1. `POST …/uploads` gives a pre-signed PUT to a private holding key,
 *    `private/incoming/<key>.<ext>`; the browser uploads straight to storage.
 * 2. `POST …/uploads/confirm { key }`: the worker opens the file, refuses
 *    anything that isn't a real JPEG/PNG/WebP or is the wrong size, fixes
 *    the rotation, drops hidden data (GPS, camera) and writes WebP sizes to
 *    `<key>/{sm,md,lg}.webp` (public, cached for a year). The original is kept
 *    privately at `private/originals/<key>.<ext>` so sizes can be remade.
 * 3. The form saves the confirmed `<key>`; the API checks it again.
 *
 * Files nothing points to (abandoned or replaced) are deleted by a daily sweep
 * after `MEDIA_LIMITS.UNUSED_GRACE_HOURS`.
 */

export const IMAGE_SIZE_NAMES = ['sm', 'md', 'lg'] as const;
export type ImageSizeName = (typeof IMAGE_SIZE_NAMES)[number];

/** What an upload is for; picks its sizes, quality and minimum size. */
export const MediaProfile = {
  ...ShopMediaKind,
  REEL_REQUEST: 'reel_request',
  EVENT: 'event',
  REPORT: 'report',
} as const;
export type MediaProfile = (typeof MediaProfile)[keyof typeof MediaProfile];

export interface ImageProfile {
  /**
   * `inside`: keep the shape, at most `width` wide and `2 × width` tall.
   * `cover`: crop the middle to `width × height` (fixed shape, e.g. 8:3 banners).
   */
  fit: 'inside' | 'cover';
  sizes: Record<ImageSizeName, { width: number; height?: number }>;
  /** WebP quality, 1–100. Higher for text (posters, banners) and logos. */
  quality: number;
  /** The shorter side must be at least this many pixels (after rotation). */
  minShortSide?: number;
  /** For `cover` profiles: the smallest picture that fills the shape. */
  minWidth?: number;
  minHeight?: number;
}

const photo = (quality: number, minShortSide: number): ImageProfile => ({
  fit: 'inside',
  sizes: { sm: { width: 480 }, md: { width: 1080 }, lg: { width: 1600 } },
  quality,
  minShortSide,
});

export const IMAGE_PROFILES: Record<MediaProfile, ImageProfile> = {
  logo: {
    fit: 'cover',
    sizes: {
      sm: { width: 128, height: 128 },
      md: { width: 256, height: 256 },
      lg: { width: 512, height: 512 },
    },
    quality: 90,
    minWidth: 128,
    minHeight: 128,
  },
  signboard: photo(82, 240),
  photo: photo(82, 240),
  item: photo(82, 240),
  poster: photo(88, 320),
  banner: {
    fit: 'inside',
    sizes: { sm: { width: 480 }, md: { width: 1080 }, lg: { width: 1920 } },
    quality: 85,
    minShortSide: 200,
  },
  /** U-04: 1600 × 600 (8:3); the larger size is for wide screens. */
  area_banner: {
    fit: 'cover',
    sizes: {
      sm: { width: 800, height: 300 },
      md: { width: 1600, height: 600 },
      lg: { width: 2400, height: 900 },
    },
    quality: 88,
    minWidth: 1200,
    minHeight: 450,
  },
  reel_request: photo(82, 240),
  event: photo(85, 320),
  report: photo(80, 120),
};

export const MEDIA_LIMITS = {
  /** Larger pictures are refused (a small file can unpack to a huge image). */
  MAX_PIXELS: 40_000_000,
  /** How long confirm waits for the worker before answering MEDIA_NOT_READY. */
  CONFIRM_TIMEOUT_MS: 30_000,
  /** Confirms per owner (shop or user) per hour. */
  CONFIRMS_PER_HOUR: 120,
  /** Unused files younger than this are kept (a form may still be saved). */
  UNUSED_GRACE_HOURS: 24,
  /** The web app shrinks photos to this longest side before uploading (speed only). */
  CLIENT_MAX_SIDE: 2560,
  /**
   * Days the private original of a processed photo is kept (bucket lifecycle
   * rule). Nothing reads originals; they only allow remaking the sizes soon
   * after an upload. Keeping them forever would be ~15 TB at India scale
   * (audit OE-4).
   */
  ORIGINAL_KEEP_DAYS: 30,
} as const;

/** POST …/uploads/confirm: the `key` from the upload ticket, after the PUT succeeded. */
export const uploadConfirmSchema = z.object({ key: mediaKeySchema });
export type UploadConfirmInput = z.input<typeof uploadConfirmSchema>;

/** Which size rules a saved key was made with, from where it is stored. */
export function profileOfImageKey(key: string): MediaProfile | null {
  const shop = /^shops\/[^/]+\/([^/]+)\//.exec(key);
  if (shop) {
    if (shop[1] === 'reel-requests') return MediaProfile.REEL_REQUEST;
    return (Object.values(ShopMediaKind) as string[]).includes(shop[1]!)
      ? (shop[1] as MediaProfile)
      : null;
  }
  if (key.startsWith('events/')) return MediaProfile.EVENT;
  if (key.startsWith('reports/')) return MediaProfile.REPORT;
  return null;
}

/**
 * `srcset` for an `<img>`, so the browser picks the size it needs
 * (`… 480w, … 1080w, … 1600w`). Undefined for images saved before WebP sizes
 * (one file): use `url` alone. Pair it with a `sizes` attribute.
 */
export function imageSrcSet(media: Media | null | undefined): string | undefined {
  if (!media || media.sizes.sm === media.sizes.lg) return undefined;
  const widths = IMAGE_PROFILES[profileOfImageKey(media.key) ?? MediaProfile.PHOTO].sizes;
  return `${media.sizes.sm} ${widths.sm.width}w, ${media.sizes.md} ${widths.md.width}w, ${media.sizes.lg} ${widths.lg.width}w`;
}
