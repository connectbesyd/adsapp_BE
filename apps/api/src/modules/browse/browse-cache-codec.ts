import type { Media } from '@adsapp/shared';

/**
 * How one list item is stored in the browse cache. A photo (`Media`: key, url
 * and three sized URLs) is kept as its key only, `{ "$m": key }`, and the URLs
 * are rebuilt on the way out with `StorageService.media`, which works them out
 * from the key alone. That keeps a cached list about a third of the size.
 */
export function packItem(item: unknown): string {
  return JSON.stringify(item, (_key, value: unknown) =>
    isMedia(value) ? { $m: value.key } : value,
  );
}

export function unpackItem<T>(raw: string, media: (key: string) => Media): T {
  return JSON.parse(raw, (_key, value: unknown) =>
    isPackedMedia(value) ? media(value.$m) : value,
  ) as T;
}

function isMedia(value: unknown): value is Media {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<Media>;
  return (
    typeof v.key === 'string' &&
    typeof v.url === 'string' &&
    !!v.sizes &&
    typeof v.sizes === 'object'
  );
}

function isPackedMedia(value: unknown): value is { $m: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === '$m' && typeof (value as { $m: unknown }).$m === 'string';
}
