import type { ImageSizeName, Media } from '@adsapp/shared';

/** Images saved before WebP sizes existed: one file with its extension (`…/<uuid>.jpg`). */
const LEGACY_IMAGE = /\.(?:jpe?g|png|webp)$/i;

export function isLegacyImageKey(key: string): boolean {
  return LEGACY_IMAGE.test(key);
}

/** Storage key of one WebP size of an image folder. */
export function imageVariantKey(key: string, size: ImageSizeName): string {
  return `${key}/${size}.webp`;
}

/**
 * `{ key, url, sizes }` for an image key. New images are folders of WebP
 * sizes; older single files (and anything not yet re-processed) get the same
 * URL for every size, so callers never need to tell them apart.
 */
export function mediaFromBase(base: string, key: string): Media {
  if (isLegacyImageKey(key)) {
    const url = `${base}/${key}`;
    return { key, url, sizes: { sm: url, md: url, lg: url } };
  }
  const sizes = {
    sm: `${base}/${imageVariantKey(key, 'sm')}`,
    md: `${base}/${imageVariantKey(key, 'md')}`,
    lg: `${base}/${imageVariantKey(key, 'lg')}`,
  };
  return { key, url: sizes.md, sizes };
}
