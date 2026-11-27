import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  MAX_SAVED_LOCATIONS,
  type SavedLocation,
  type savedLocationInputSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';

type Input = z.output<typeof savedLocationInputSchema>;
type Tx = Prisma.TransactionClient;

interface Row {
  id: string;
  label: string;
  line: string | null;
  landmark: string | null;
  area: string | null;
  pincode: string | null;
  is_default: boolean;
  lat: number;
  lng: number;
}

const notFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Saved location not found.', HttpStatus.NOT_FOUND);

/**
 * Saved locations (U-02, U-18): Home, Work, … A map pin plus an address, used
 * to browse from and later as delivery addresses. Up to 10; one is the
 * default (the first one saved, unless the user picks another). The pin is a
 * PostGIS column, so rows are written with parameterised raw SQL.
 */
@Injectable()
export class LocationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string): Promise<SavedLocation[]> {
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT id, label, line, landmark, area, pincode, is_default,
             ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
      FROM addresses WHERE user_id = ${userId}::uuid
      ORDER BY is_default DESC, created_at`;
    return rows.map(toLocation);
  }

  async create(userId: string, input: Input): Promise<SavedLocation> {
    const id = await this.prisma.$transaction(async (tx) => {
      // Lock the user's row so two parallel saves can't pass the limit together.
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const count = await tx.address.count({ where: { userId } });
      if (count >= MAX_SAVED_LOCATIONS) {
        throw new AppError(
          ErrorCode.LOCATION_LIMIT_REACHED,
          `You can save up to ${MAX_SAVED_LOCATIONS} locations. Remove one first.`,
          HttpStatus.CONFLICT,
        );
      }
      const isDefault = input.isDefault || count === 0;
      if (isDefault) await tx.address.updateMany({ where: { userId }, data: { isDefault: false } });
      const [row] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO addresses (id, user_id, label, line, landmark, area, pincode, location, is_default, updated_at)
        VALUES (gen_random_uuid(), ${userId}::uuid, ${input.label}, ${input.line ?? null},
                ${input.landmark ?? null}, ${input.area ?? null}, ${input.pincode ?? null},
                ST_SetSRID(ST_MakePoint(${input.lng}, ${input.lat}), 4326)::geography,
                ${isDefault}, now())
        RETURNING id`;
      return row!.id;
    });
    return this.one(userId, id);
  }

  async replace(userId: string, id: string, input: Input): Promise<SavedLocation> {
    await this.prisma.$transaction(async (tx) => {
      const current = await this.owned(tx, userId, id);
      // Unticking the only default keeps it the default.
      const isDefault = input.isDefault || current.isDefault;
      if (isDefault && !current.isDefault) {
        await tx.address.updateMany({ where: { userId }, data: { isDefault: false } });
      }
      await tx.$executeRaw`
        UPDATE addresses SET label = ${input.label}, line = ${input.line ?? null},
          landmark = ${input.landmark ?? null}, area = ${input.area ?? null},
          pincode = ${input.pincode ?? null},
          location = ST_SetSRID(ST_MakePoint(${input.lng}, ${input.lat}), 4326)::geography,
          is_default = ${isDefault}, updated_at = now()
        WHERE id = ${id}::uuid AND user_id = ${userId}::uuid`;
    });
    return this.one(userId, id);
  }

  /** Deleting the default makes the oldest remaining location the default. */
  async remove(userId: string, id: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const current = await this.owned(tx, userId, id);
      await tx.address.delete({ where: { id } });
      if (current.isDefault) {
        const next = await tx.address.findFirst({
          where: { userId },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        });
        if (next) await tx.address.update({ where: { id: next.id }, data: { isDefault: true } });
      }
    });
  }

  private async owned(tx: Tx, userId: string, id: string): Promise<{ isDefault: boolean }> {
    const row = await tx.address.findFirst({ where: { id, userId }, select: { isDefault: true } });
    if (!row) throw notFound();
    return row;
  }

  private async one(userId: string, id: string): Promise<SavedLocation> {
    const found = (await this.list(userId)).find((l) => l.id === id);
    if (!found) throw notFound();
    return found;
  }
}

function toLocation(r: Row): SavedLocation {
  return {
    id: r.id,
    label: r.label,
    lat: r.lat,
    lng: r.lng,
    line: r.line,
    landmark: r.landmark,
    area: r.area,
    pincode: r.pincode,
    isDefault: r.is_default,
  };
}
