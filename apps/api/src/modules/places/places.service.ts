import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type Category,
  ErrorCode,
  inIndia,
  type Place,
  type PlaceRef,
  PLACES,
  type PlacesQuery,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { escapeLike } from '../browse/browse-queries';

type Db = Pick<PrismaService, 'pincode'>;

/** "Outside India": shops, events and videos can be anywhere in India, nowhere else. */
export const outsideIndia = () =>
  new AppError(
    ErrorCode.OUTSIDE_SERVICE_AREA,
    'Adsapp works only in India. Check the pin on the map.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    { field: 'location' },
  );

export function assertInIndia(p: { lat: number; lng: number }): void {
  if (!inIndia(p)) throw outsideIndia();
}

const unknownPincode = (path: string) =>
  new AppError(
    ErrorCode.VALIDATION_FAILED,
    "We don't know this PIN code. Check it and try again.",
    HttpStatus.BAD_REQUEST,
    { issues: [{ path, message: 'Unknown PIN code' }] },
  );

interface PlaceRow {
  pincode: string;
  name: string;
  district: string;
  state: string;
  lat: number;
  lng: number;
  radius_km: number;
  shop_count: number;
  distance_m: number | null;
}

/** The names of some pincodes (one query), for mapping rows to responses. */
export async function placeRefs(db: Db, codes: (string | null)[]): Promise<Map<string, PlaceRef>> {
  const wanted = [...new Set(codes.filter((c): c is string => !!c))];
  if (wanted.length === 0) return new Map();
  const rows = await db.pincode.findMany({
    where: { pincode: { in: wanted } },
    select: { pincode: true, name: true, district: true, state: true },
  });
  return new Map(rows.map((r) => [r.pincode, r]));
}

/** A pincode from India Post's directory with its names, else VALIDATION_FAILED on `path`. */
export async function assertKnownPincode(
  db: Db,
  pincode: string,
  path = 'pincode',
): Promise<PlaceRef> {
  const ref = (await placeRefs(db, [pincode])).get(pincode);
  if (!ref) throw unknownPincode(path);
  return ref;
}

/**
 * The state an event takes place in, for the place of supply of its invoice:
 * that of the nearest pincode within 50 km of its point (India Post's office
 * coordinates, else a place built from shops). Null when nothing is near.
 */
export async function eventState(
  db: Pick<PrismaService, '$queryRaw'>,
  eventId: string,
): Promise<string | null> {
  const rows = await db.$queryRaw<{ state: string }[]>`
    WITH ev AS (SELECT location FROM local_events WHERE id = ${eventId}::uuid AND location IS NOT NULL)
    SELECT state FROM (
      SELECT pc.state, ST_Distance(pc.centre, ev.location) AS d
      FROM ev JOIN pincodes pc ON pc.centre IS NOT NULL AND ST_DWithin(pc.centre, ev.location, 50000)
      UNION ALL
      SELECT pc.state, ST_Distance(pl.centre, ev.location) AS d
      FROM ev JOIN places pl ON ST_DWithin(pl.centre, ev.location, 50000)
      JOIN pincodes pc ON pc.pincode = pl.pincode
    ) near
    ORDER BY d LIMIT 1`;
  return rows[0]?.state ?? null;
}

/**
 * Categories (A-10) and places: India Post's pincodes and the places built
 * from live shops (decided 7 Dec 2026, no hand-drawn areas).
 */
@Injectable()
export class PlacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** Active categories in display order (wizard icons, feed filters). */
  listCategories(): Promise<Category[]> {
    return this.prisma.category.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, slug: true, icon: true },
    });
  }

  findActiveCategory(id: string): Promise<{ id: string } | null> {
    return this.prisma.category.findFirst({ where: { id, isActive: true }, select: { id: true } });
  }

  async placeRef(pincode: string | null): Promise<PlaceRef | null> {
    if (!pincode) return null;
    return (await placeRefs(this.prisma, [pincode])).get(pincode) ?? null;
  }

  /** A pincode from India Post's directory, else VALIDATION_FAILED on `path`. */
  assertPincode(pincode: string, path = 'pincode'): Promise<PlaceRef> {
    return assertKnownPincode(this.prisma, pincode, path);
  }

  /**
   * GET /browse/places. With a location: places with at least
   * `placeMinShops` live shops within 30 km, nearest first. With `q`: places
   * whose locality starts with it (or contains it) or whose pincode starts
   * with it, any size, most shops first (nearest first when a location is
   * sent too).
   */
  async list(q: PlacesQuery): Promise<Place[]> {
    const at =
      q.lat !== undefined && q.lng !== undefined
        ? Prisma.sql`ST_SetSRID(ST_MakePoint(${q.lng}, ${q.lat}), 4326)::geography`
        : null;
    const distance = at ? Prisma.sql`ST_Distance(pl.centre, ${at})` : Prisma.sql`NULL::float8`;
    let where: Prisma.Sql;
    let order: Prisma.Sql;
    if (q.q) {
      const text = q.q.toLowerCase();
      where = /^\d+$/.test(text)
        ? Prisma.sql`pl.pincode LIKE ${`${text}%`}`
        : Prisma.sql`(lower(pc.name) LIKE ${`%${escapeLike(text)}%`} OR lower(pc.district) LIKE ${`${escapeLike(text)}%`})`;
      order = at
        ? Prisma.sql`(lower(pc.name) LIKE ${`${escapeLike(text)}%`}) DESC, distance_m, pl.shop_count DESC`
        : Prisma.sql`(lower(pc.name) LIKE ${`${escapeLike(text)}%`}) DESC, pl.shop_count DESC, pc.name`;
    } else {
      const { placeMinShops } = await this.settings.get();
      where = Prisma.sql`pl.shop_count >= ${placeMinShops}
        AND ST_DWithin(pl.centre, ${at!}, ${PLACES.NEAR_MAX_KM * 1000})`;
      order = Prisma.sql`distance_m`;
    }
    const rows = await this.prisma.$queryRaw<PlaceRow[]>`
      SELECT pl.pincode, pc.name, pc.district, pc.state,
             ST_Y(pl.centre::geometry) AS lat, ST_X(pl.centre::geometry) AS lng,
             pl.radius_km, pl.shop_count, ${distance} AS distance_m
      FROM places pl JOIN pincodes pc ON pc.pincode = pl.pincode
      WHERE ${where}
      ORDER BY ${order}
      LIMIT ${PLACES.LIST_LIMIT}`;
    return rows.map((r) => ({
      pincode: r.pincode,
      name: r.name,
      district: r.district,
      state: r.state,
      lat: Number(r.lat),
      lng: Number(r.lng),
      radiusKm: r.radius_km,
      shopCount: r.shop_count,
      distanceKm: r.distance_m == null ? null : Math.round(Number(r.distance_m) / 100) / 10,
    }));
  }
}
