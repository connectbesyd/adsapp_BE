import type { ImageSizeName, Media } from '@adsapp/shared';

/** Storage key of one WebP size of an image folder. */
export function imageVariantKey(key: string, size: ImageSizeName): string {
  return `${key}/${size}.webp`;
}

/** `{ key, url, sizes }` for an image key: a folder of WebP sizes; `url` is `md`. */
export function mediaFromBase(base: string, key: string): Media {
  const sizes = {
    sm: `${base}/${imageVariantKey(key, 'sm')}`,
    md: `${base}/${imageVariantKey(key, 'md')}`,
    lg: `${base}/${imageVariantKey(key, 'lg')}`,
  };
  return { key, url: sizes.md, sizes };
}
