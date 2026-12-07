import { Injectable, Logger } from '@nestjs/common';
import { PLACES, placeRadiusKm } from '@adsapp/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';

interface PlaceStats {
  pincode: string;
  lat: number;
  lng: number;
  shop_count: number;
  p90_m: number | null;
}

export interface RebuildResult {
  places: number;
  suspectShops: number;
}

/**
 * Builds the places (pincodes with live shops) from the shops' pins, every
 * hour on the maintenance queue. First it flags shops whose pin is more than
 * PLACES.SUSPECT_KM from the middle (geometric median) of their pincode's
 * live shops, or whose pincode isn't in India Post's directory: a typo or a
 * wrong pin, for a manager to check (`Shop.pincodeSuspect`, admin shop
 * filter). Flagged shops still show in the feeds; they only don't count for
 * the place. Then each pincode's place gets the middle of its other live
 * shops, how many there are and the radius that covers 90% of them.
 */
@Injectable()
export class PlacesRebuildService {
  private readonly logger = new Logger(PlacesRebuildService.name);

  constructor(private readonly prisma: PrismaService) {}

  async rebuild(): Promise<RebuildResult> {
    const suspectM = PLACES.SUSPECT_KM * 1000;
    await this.prisma.$executeRaw`
      WITH mid AS (
        SELECT s.pincode, ST_GeometricMedian(ST_Collect(s.location::geometry))::geography AS c
        FROM shops s JOIN pincodes pc ON pc.pincode = s.pincode
        WHERE s.status = 'live' AND s.location IS NOT NULL
        GROUP BY s.pincode
        HAVING COUNT(*) >= ${PLACES.SUSPECT_MIN_SHOPS}
      ),
      flags AS (
        SELECT s.id,
          CASE
            WHEN s.pincode IS NULL OR s.location IS NULL THEN false
            WHEN NOT EXISTS (SELECT 1 FROM pincodes pc WHERE pc.pincode = s.pincode) THEN true
            WHEN m.c IS NOT NULL THEN NOT ST_DWithin(s.location, m.c, ${suspectM})
            ELSE false
          END AS flag
        FROM shops s LEFT JOIN mid m ON m.pincode = s.pincode
      )
      UPDATE shops s SET pincode_suspect = f.flag
      FROM flags f
      WHERE f.id = s.id AND s.pincode_suspect IS DISTINCT FROM f.flag`;

    const stats = await this.prisma.$queryRaw<PlaceStats[]>`
      WITH good AS (
        SELECT s.pincode, s.location
        FROM shops s JOIN pincodes pc ON pc.pincode = s.pincode
        WHERE s.status = 'live' AND s.location IS NOT NULL AND NOT s.pincode_suspect
      ),
      mid AS (
        SELECT pincode, COUNT(*)::int AS n,
          CASE WHEN COUNT(*) >= ${PLACES.SUSPECT_MIN_SHOPS}
            THEN ST_GeometricMedian(ST_Collect(location::geometry))
            ELSE ST_Centroid(ST_Collect(location::geometry)) END AS c
        FROM good GROUP BY pincode
      )
      SELECT m.pincode, ST_Y(m.c) AS lat, ST_X(m.c) AS lng, m.n AS shop_count,
        percentile_cont(0.9) WITHIN GROUP (ORDER BY ST_Distance(g.location, m.c::geography)) AS p90_m
      FROM mid m JOIN good g ON g.pincode = m.pincode
      GROUP BY m.pincode, m.c, m.n`;

    const pincodes = stats.map((s) => s.pincode);
    const lats = stats.map((s) => Number(s.lat));
    const lngs = stats.map((s) => Number(s.lng));
    const counts = stats.map((s) => s.shop_count);
    const radii = stats.map((s) => placeRadiusKm(Number(s.p90_m ?? 0)));
    // One transaction: readers see the old places until the new ones are in.
    await this.prisma.$transaction([
      this.prisma.$executeRaw`DELETE FROM places`,
      this.prisma.$executeRaw`
        INSERT INTO places (pincode, centre, radius_km, shop_count, updated_at)
        SELECT v.pincode, ST_SetSRID(ST_MakePoint(v.lng, v.lat), 4326)::geography,
               v.radius_km, v.shop_count, now()
        FROM unnest(${pincodes}::text[], ${lats}::float8[], ${lngs}::float8[],
                    ${radii}::int[], ${counts}::int[]) AS v(pincode, lat, lng, radius_km, shop_count)`,
    ]);
    const suspectShops = await this.prisma.shop.count({ where: { pincodeSuspect: true } });
    this.logger.log(`Places rebuilt: ${stats.length} places, ${suspectShops} shops flagged`);
    return { places: stats.length, suspectShops };
  }
}
