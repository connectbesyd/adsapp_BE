import { BROWSE_PAGE_SIZE } from '@adsapp/shared';

/** Distance bands for "priority ranking" (Premium): premium shops lead within each band. */
export const PRIORITY_BAND_M = 1000;

interface Rankable {
  distance_m: number;
  plan_code: string;
}

/**
 * Nearest first (rule 1). Premium shops get "priority ranking in search"
 * (PRD §4): inside each 1 km band they come before other shops, so a premium
 * shop never jumps ahead of a shop that is a band nearer. `newest` sorts by
 * the given date, newest first.
 */
export function rank<T extends Rankable>(
  rows: T[],
  sort: 'distance' | 'newest',
  newest: (row: T) => Date | null,
): T[] {
  const copy = [...rows];
  if (sort === 'newest') {
    return copy.sort((a, b) => (newest(b)?.getTime() ?? 0) - (newest(a)?.getTime() ?? 0));
  }
  const band = (r: T) => Math.floor(r.distance_m / PRIORITY_BAND_M);
  const premium = (r: T) => (r.plan_code === 'premium' ? 0 : 1);
  return copy.sort(
    (a, b) => band(a) - band(b) || premium(a) - premium(b) || a.distance_m - b.distance_m,
  );
}

/** Page n (1-based) of 20, with whether more pages follow. */
export function paginate<T>(
  rows: T[],
  page: number,
): { items: T[]; page: number; hasMore: boolean } {
  const start = (page - 1) * BROWSE_PAGE_SIZE;
  return {
    items: rows.slice(start, start + BROWSE_PAGE_SIZE),
    page,
    hasMore: rows.length > start + BROWSE_PAGE_SIZE,
  };
}

/** ~1.1 km grid: the cache key and the point the distances are measured from (rule 1). */
export function roundPoint(lat: number, lng: number): { lat: number; lng: number } {
  return { lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100 };
}
