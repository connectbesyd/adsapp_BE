import { BROWSE_PAGE_SIZE } from '@adsapp/shared';

/** Distance bands for "priority ranking" (a package flag, Premium by default): those shops lead within each band. */
export const PRIORITY_BAND_M = 1000;

interface Rankable {
  distance_m: number;
  /** The shop's package has priority ranking (A-09). */
  priority: boolean;
}

/**
 * Nearest first (rule 1). Shops whose package has "priority ranking" (PRD §4,
 * Premium by default) come before other shops inside each 1 km band, so such
 * a shop never jumps ahead of a shop that is a band nearer. `newest` sorts by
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
  const premium = (r: T) => (r.priority ? 0 : 1);
  return copy.sort(
    (a, b) => band(a) - band(b) || premium(a) - premium(b) || a.distance_m - b.distance_m,
  );
}

/** The admin-editable numbers of the popular order (A-09, PRD §10 "Feed ranking"). */
export interface FeedRankSettings {
  /** The nearness factor halves at this distance (default 5 km). */
  distanceKm: number;
  /** The freshness factor halves after this many days (default 7). */
  freshnessDays: number;
  /** Multiplier for offers of plans with priority ranking (Premium, default 1.5). */
  premiumBoost: number;
}

/** What the score of one post (offer or event) is made of. */
export interface PostSignals {
  likes: number;
  distanceM: number;
  /** When the post went live: offer = later of publish and valid-from; event = payment verified. */
  liveAt: Date;
  /** Offer of a plan with priority ranking. Never true for events. */
  boosted: boolean;
}

const DAY_MS = 86_400_000;

/**
 * score = (likes + 1) × 1/(1 + km/D) × 1/(1 + days/H) × boost (U-34).
 * More likes rank higher, but the score halves at D km and again after H days,
 * so a far or old post doesn't stay on top on likes alone. The +1 lets a post
 * without likes still rank.
 */
export function feedScore(p: PostSignals, s: FeedRankSettings, now: Date): number {
  const km = Math.max(0, p.distanceM) / 1000;
  const days = Math.max(0, now.getTime() - p.liveAt.getTime()) / DAY_MS;
  const nearness = 1 / (1 + km / s.distanceKm);
  const freshness = 1 / (1 + days / s.freshnessDays);
  return (Math.max(0, p.likes) + 1) * nearness * freshness * (p.boosted ? s.premiumBoost : 1);
}

/** Highest score first; equal scores: nearer first, then newer. */
export function rankByScore<T>(
  rows: T[],
  signals: (row: T) => PostSignals,
  s: FeedRankSettings,
  now: Date,
): T[] {
  return rows
    .map((row) => {
      const p = signals(row);
      return { row, p, score: feedScore(p, s, now) };
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.p.distanceM - b.p.distanceM ||
        b.p.liveAt.getTime() - a.p.liveAt.getTime(),
    )
    .map((r) => r.row);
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
