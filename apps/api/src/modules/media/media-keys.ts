import { randomUUID } from 'node:crypto';

/**
 * Image keys. A confirmed image is a folder `<prefix><uuid>` holding WebP
 * sizes; images saved before that are single files `<prefix><uuid>.<ext>`.
 * Uploads wait privately at `private/incoming/<key>.<ext>` until confirmed;
 * originals are kept at `private/originals/<key>.<ext>`.
 */
export const INCOMING_PREFIX = 'private/incoming/';
export const ORIGINALS_PREFIX = 'private/originals/';
/** Public image folders; the daily sweep looks only here (never at other private files). */
export const PUBLIC_IMAGE_PREFIXES = ['shops/', 'events/', 'reports/'] as const;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export const IMAGE_EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
} as const;
export type ImageExtension = (typeof IMAGE_EXTENSIONS)[keyof typeof IMAGE_EXTENSIONS];

export const EXTENSION_TYPES: Record<ImageExtension, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A new image key under a prefix like `shops/<shopId>/logo/`. */
export function newImageKey(prefix: string): string {
  return `${prefix}${randomUUID()}`;
}

export function incomingKey(key: string, ext: ImageExtension): string {
  return `${INCOMING_PREFIX}${key}.${ext}`;
}

export function originalKey(key: string, ext: ImageExtension): string {
  return `${ORIGINALS_PREFIX}${key}.${ext}`;
}

/** The image key and extension of a holding key issued under `prefix`, or null. */
export function parseIncomingKey(
  incoming: string,
  prefix: string,
): { key: string; ext: ImageExtension } | null {
  const match = new RegExp(
    `^${escape(INCOMING_PREFIX)}(${escape(prefix)}${UUID})\\.(jpg|png|webp)$`,
  ).exec(incoming);
  return match ? { key: match[1]!, ext: match[2] as ImageExtension } : null;
}

/** Whether a saved key is an image issued under `prefix` (confirmed folder, or an older file). */
export function isImageKey(key: string, prefix: string): boolean {
  return new RegExp(`^${escape(prefix)}${UUID}(?:\\.(?:jpg|png|webp))?$`).test(key);
}

/**
 * The saved key a stored file belongs to: `<key>/md.webp` → `<key>`, an older
 * single file → itself, an original → its image key; null for anything else.
 */
export function ownerKeyOf(objectKey: string): string | null {
  if (objectKey.startsWith(ORIGINALS_PREFIX)) {
    return objectKey.slice(ORIGINALS_PREFIX.length).replace(/\.(?:jpg|png|webp)$/, '');
  }
  const variant = /^(.+)\/(?:sm|md|lg)\.webp$/.exec(objectKey);
  if (variant) return variant[1]!;
  return /\.(?:jpe?g|png|webp)$/i.test(objectKey) ? objectKey : null;
}
