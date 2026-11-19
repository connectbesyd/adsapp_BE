import { Injectable } from '@nestjs/common';
import type { Category } from '@adsapp/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';

/** Reference data managed by admins (A-10): categories, cities and areas. */
@Injectable()
export class PlacesService {
  constructor(private readonly prisma: PrismaService) {}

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

  /**
   * The active service area whose circle contains the point (CLAUDE.md rule 3),
   * nearest centre first when circles overlap. Null when the point is outside
   * every active area.
   */
  async findAreaForPoint(lat: number, lng: number): Promise<{ id: string; name: string } | null> {
    const rows = await this.prisma.$queryRaw<{ id: string; name: string }[]>`
      SELECT a.id, a.name
      FROM areas a
      JOIN cities c ON c.id = a.city_id
      WHERE a.is_active AND c.is_active AND a.centre IS NOT NULL
        AND ST_DWithin(a.centre, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, a.radius_m)
      ORDER BY ST_Distance(a.centre, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography)
      LIMIT 1`;
    return rows[0] ?? null;
  }
}
