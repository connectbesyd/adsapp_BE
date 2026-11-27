import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AdminArea,
  type AdminCategory,
  type AdminCity,
  type areaInputSchema,
  type categoryInputSchema,
  type cityInputSchema,
  ErrorCode,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';

type CityInput = z.output<typeof cityInputSchema>;
type AreaInput = z.output<typeof areaInputSchema>;
type CategoryInput = z.output<typeof categoryInputSchema>;

interface AreaRow {
  id: string;
  city_id: string;
  city_name: string;
  name: string;
  slug: string;
  lat: number | null;
  lng: number | null;
  radius_m: number;
  is_active: boolean;
  shop_count: bigint;
}

const taken = (what: string) =>
  new AppError(ErrorCode.CONFLICT, `A ${what} with this name already exists.`, HttpStatus.CONFLICT);
const notFound = (what: string) =>
  new AppError(ErrorCode.NOT_FOUND, `${what} not found.`, HttpStatus.NOT_FOUND);

/**
 * Cities, service areas and categories (A-10): add, edit, switch on or off.
 * An area is a centre point and a radius; a shop's area is taken from its
 * pin when the owner saves the location. Switching an area or category off
 * hides it from the wizard and filters; shops already in it keep it. Logged.
 */
@Injectable()
export class AdminPlacesService {
  constructor(private readonly prisma: PrismaService) {}

  async cities(): Promise<AdminCity[]> {
    const rows = await this.prisma.city.findMany({
      orderBy: [{ state: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { areas: true } } },
    });
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      state: c.state,
      isActive: c.isActive,
      areaCount: c._count.areas,
    }));
  }

  async saveCity(
    actorId: string,
    id: string | null,
    input: CityInput,
    ip: string | null,
  ): Promise<AdminCity> {
    const cityId = await this.write(actorId, 'city', id, ip, (tx) =>
      id ? tx.city.update({ where: { id }, data: input }) : tx.city.create({ data: input }),
    ).catch(rethrow('city'));
    return (await this.cities()).find((c) => c.id === cityId)!;
  }

  async areas(): Promise<AdminArea[]> {
    const rows = await this.prisma.$queryRaw<AreaRow[]>`
      SELECT a.id, a.city_id, c.name AS city_name, a.name, a.slug,
             ST_Y(a.centre::geometry) AS lat, ST_X(a.centre::geometry) AS lng,
             a.radius_m, a.is_active,
             (SELECT COUNT(*) FROM shops s WHERE s.area_id = a.id) AS shop_count
      FROM areas a JOIN cities c ON c.id = a.city_id
      ORDER BY c.name, a.name`;
    return rows.map((r) => ({
      id: r.id,
      cityId: r.city_id,
      cityName: r.city_name,
      name: r.name,
      slug: r.slug,
      lat: r.lat,
      lng: r.lng,
      radiusM: r.radius_m,
      isActive: r.is_active,
      shopCount: Number(r.shop_count),
    }));
  }

  async saveArea(
    actorId: string,
    id: string | null,
    input: AreaInput,
    ip: string | null,
  ): Promise<AdminArea> {
    const city = await this.prisma.city.findUnique({
      where: { id: input.cityId },
      select: { name: true },
    });
    if (!city) throw notFound('City');
    const slug = input.slug ?? slugify(`${city.name} ${input.name}`);
    const areaId = await this.write(actorId, 'area', id, ip, async (tx) => {
      const data = {
        cityId: input.cityId,
        name: input.name,
        slug,
        radiusM: input.radiusM,
        isActive: input.isActive,
      };
      const area = id
        ? await tx.area.update({ where: { id }, data })
        : await tx.area.create({ data });
      await tx.$executeRaw`
        UPDATE areas SET centre = ST_SetSRID(ST_MakePoint(${input.lng}, ${input.lat}), 4326)::geography
        WHERE id = ${area.id}::uuid`;
      return area;
    }).catch(rethrow('area'));
    return (await this.areas()).find((a) => a.id === areaId)!;
  }

  async categories(): Promise<AdminCategory[]> {
    const rows = await this.prisma.category.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { shops: true } } },
    });
    return rows.map((c) => ({
      id: c.id,
      name: c.name,
      slug: c.slug,
      icon: c.icon,
      sortOrder: c.sortOrder,
      isActive: c.isActive,
      shopCount: c._count.shops,
    }));
  }

  async saveCategory(
    actorId: string,
    id: string | null,
    input: CategoryInput,
    ip: string | null,
  ): Promise<AdminCategory> {
    const data = { ...input, slug: input.slug ?? slugify(input.name), icon: input.icon ?? null };
    const categoryId = await this.write(actorId, 'category', id, ip, (tx) =>
      id ? tx.category.update({ where: { id }, data }) : tx.category.create({ data }),
    ).catch(rethrow('category'));
    return (await this.categories()).find((c) => c.id === categoryId)!;
  }

  /** Creates or updates in a transaction and logs before/after. Returns the row id. */
  private async write(
    actorId: string,
    kind: 'city' | 'area' | 'category',
    id: string | null,
    ip: string | null,
    change: (tx: Prisma.TransactionClient) => Promise<{ id: string }>,
  ): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const before = id ? await this.snapshot(tx, kind, id) : null;
      if (id && !before) throw notFound(kind[0]!.toUpperCase() + kind.slice(1));
      const row = await change(tx);
      await logActivity(tx, {
        actorId,
        action: `${kind}.${id ? 'update' : 'create'}`,
        targetType: kind,
        targetId: row.id,
        ...(before && { before }),
        after: (await this.snapshot(tx, kind, row.id)) ?? {},
        ip,
      });
      return row.id;
    });
  }

  private async snapshot(
    tx: Prisma.TransactionClient,
    kind: string,
    id: string,
  ): Promise<Prisma.InputJsonObject | null> {
    const row =
      kind === 'city'
        ? await tx.city.findUnique({
            where: { id },
            select: { name: true, state: true, isActive: true },
          })
        : kind === 'area'
          ? await tx.area.findUnique({
              where: { id },
              select: { name: true, slug: true, radiusM: true, isActive: true, cityId: true },
            })
          : await tx.category.findUnique({
              where: { id },
              select: { name: true, slug: true, icon: true, sortOrder: true, isActive: true },
            });
    return row;
  }
}

function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function rethrow(what: string) {
  return (error: unknown): never => {
    if (isUniqueViolation(error)) throw taken(what);
    throw error;
  };
}
