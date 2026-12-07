import { z } from 'zod';

/**
 * Places by pincode (decided 7 Dec 2026). Adsapp has no hand-drawn service
 * areas: shops, events and videos can be anywhere in India and browsing is by
 * distance (rule 1). A *place* is a pincode that has live shops; its name,
 * district and state come from India Post's pincode directory (table
 * `pincodes`, loaded with `pnpm --filter api pincodes:import`). Places are
 * rebuilt every hour from the shops' pins, so a user can pick "Edappally ·
 * 142 shops" and browse around it.
 */

export const PLACES = {
  /** A shop further than this from the middle of its pincode's other shops is flagged. */
  SUSPECT_KM: 15,
  /** The middle is only trusted with at least this many live shops in the pincode. */
  SUSPECT_MIN_SHOPS: 3,
  /** Places returned by GET /browse/places. */
  LIST_LIMIT: 12,
  /** Places near a point are looked for this far away at most. */
  NEAR_MAX_KM: 30,
} as const;

/**
 * Roughly India's mainland and islands. A coarse gate: points outside it can't
 * have shops, events or videos, and get an empty feed without a query.
 */
export const INDIA_BOUNDS = { minLat: 6.5, maxLat: 37.5, minLng: 68, maxLng: 97.5 } as const;

export function inIndia(p: { lat: number; lng: number }): boolean {
  return (
    p.lat >= INDIA_BOUNDS.minLat &&
    p.lat <= INDIA_BOUNDS.maxLat &&
    p.lng >= INDIA_BOUNDS.minLng &&
    p.lng <= INDIA_BOUNDS.maxLng
  );
}

export const pincodeSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d{5}$/, 'Enter a 6-digit PIN code');

/**
 * The radius a place opens with: the smallest allowed radius that covers
 * 90% of its shops (at least 1 km, at most 20 km).
 */
export function placeRadiusKm(p90Metres: number): number {
  const km = p90Metres / 1000;
  // The browse radii (RADII_KM) up to 20; not imported, so shops.ts can use this file.
  return [1, 3, 5, 10, 20].find((r) => r >= km) ?? 20;
}

/** A pincode with its names (shop, creator home, invoices). */
export const placeRefSchema = z.object({
  pincode: z.string(),
  /** The post office's locality, e.g. "Edappally". */
  name: z.string(),
  district: z.string(),
  state: z.string(),
});
export type PlaceRef = z.infer<typeof placeRefSchema>;

/** GET /browse/places: places near a point, or found by name or pincode. */
export const placesQuerySchema = z
  .object({
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    /** A locality name or the start of a pincode. */
    q: z.string().trim().min(2).max(60).optional(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    message: 'Send lat and lng together',
    path: ['lat'],
  })
  .refine((v) => v.lat !== undefined || v.q !== undefined, {
    message: 'Send a location or a search',
    path: ['q'],
  });
export type PlacesQuery = z.output<typeof placesQuerySchema>;

export const placeSchema = placeRefSchema.extend({
  /** Middle of the place's shops: send it as lat/lng to the feeds. */
  lat: z.number(),
  lng: z.number(),
  /** The radius to open the place with (one of the allowed radii). */
  radiusKm: z.number().int(),
  shopCount: z.number().int(),
  /** From the sent location; null without one. */
  distanceKm: z.number().nullable(),
});
export type Place = z.infer<typeof placeSchema>;

export const placeListSchema = z.object({ items: z.array(placeSchema) });
export type PlaceList = z.infer<typeof placeListSchema>;

/** "Edappally, Ernakulam" — the locality and its district, once when they match. */
export function placeLabel(p: Pick<PlaceRef, 'name' | 'district'>): string {
  return p.name.toLowerCase() === p.district.toLowerCase() ? p.name : `${p.name}, ${p.district}`;
}
