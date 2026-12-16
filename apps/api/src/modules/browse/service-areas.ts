import { Injectable } from '@nestjs/common';
import { INDIA_BOUNDS as B, inIndia } from '@adsapp/shared';

/** Slack for the ~1 km rounding of the browse point and the coarse distance maths. */
const SLACK_M = 2_000;
const M_PER_DEGREE = 111_320;

/**
 * Where browsing can find anything (audit P1/N3). There are no hand-drawn
 * areas any more (places by pincode, 7 Dec 2026): shops, events and videos
 * can be anywhere in India and nowhere else, so a search circle that can't
 * reach India gets an empty answer without touching the cache or the DB,
 * which keeps the cache keys to points in and around India.
 */
@Injectable()
export class ServiceAreas {
  /** The search circle can reach India. Async so callers needn't change if this reads data again. */
  reaches(point: { lat: number; lng: number }, radiusM: number): Promise<boolean> {
    return Promise.resolve(reachesIndia(point, radiusM));
  }
}

/** Moves the point up to (radius + slack) towards India's bounds, then checks it is inside. */
export function reachesIndia(point: { lat: number; lng: number }, radiusM: number): boolean {
  const reachDeg = (radiusM + SLACK_M) / M_PER_DEGREE;
  // Longitude degrees shrink with latitude; use the shortest one in India (at its north edge).
  const lngReachDeg = reachDeg / Math.cos((B.maxLat * Math.PI) / 180);
  const toward = (v: number, min: number, max: number, by: number) =>
    v < min ? Math.min(min, v + by) : v > max ? Math.max(max, v - by) : v;
  return inIndia({
    lat: toward(point.lat, B.minLat, B.maxLat, reachDeg),
    lng: toward(point.lng, B.minLng, B.maxLng, lngReachDeg),
  });
}
