import { HttpStatus, Injectable } from '@nestjs/common';
import { type AdminCategory, type categoryInputSchema, ErrorCode } from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';

type CategoryInput = z.output<typeof categoryInputSchema>;

const taken = (what: string) =>
  new AppError(ErrorCode.CONFLICT, `A ${what} with this name already exists.`, HttpStatus.CONFLICT);
const notFound = (what: string) =>
  new AppError(ErrorCode.NOT_FOUND, `${what} not found.`, HttpStatus.NOT_FOUND);

/**
 * Shop categories (A-10): add, edit, switch on or off. Switching a category
 * off hides it from the wizard and filters; shops already in it keep it.
 * Logged. (Places come from India Post pincodes, not from admins.)
 */
@Injectable()
export class AdminPlacesService {
  constructor(private readonly prisma: PrismaService) {}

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
    kind: 'category',
    id: string | null,
    ip: string | null,
    change: (tx: Prisma.TransactionClient) => Promise<{ id: string }>,
  ): Promise<string> {
    return this.prisma.$transaction(async (tx) => {
      const before = id ? await this.snapshot(tx, id) : null;
      if (id && !before) throw notFound(kind[0]!.toUpperCase() + kind.slice(1));
      const row = await change(tx);
      await logActivity(tx, {
        actorId,
        action: `${kind}.${id ? 'update' : 'create'}`,
        targetType: kind,
        targetId: row.id,
        ...(before && { before }),
        after: (await this.snapshot(tx, row.id)) ?? {},
        ip,
      });
      return row.id;
    });
  }

  private snapshot(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<Prisma.InputJsonObject | null> {
    return tx.category.findUnique({
      where: { id },
      select: { name: true, slug: true, icon: true, sortOrder: true, isActive: true },
    });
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
