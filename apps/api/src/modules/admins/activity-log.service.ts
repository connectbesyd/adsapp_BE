import { Injectable } from '@nestjs/common';
import {
  ADMIN_ROLES,
  type ActivityLogEntry,
  type ActivityLogPage,
  type activityLogQuerySchema,
  canManageAdminRole,
} from '@adsapp/shared';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';

type Query = z.output<typeof activityLogQuerySchema>;

const entrySelect = {
  id: true,
  action: true,
  targetType: true,
  targetId: true,
  before: true,
  after: true,
  ip: true,
  createdAt: true,
  actor: { select: { id: true, name: true, email: true, role: true } },
} satisfies Prisma.ActivityLogSelect;

type Row = Prisma.ActivityLogGetPayload<{ select: typeof entrySelect }>;

/**
 * Reads the activity log (A-16). Visibility follows the PRD privilege matrix:
 * super admin and admin see everything (including system entries), a manager
 * sees their own actions and those of the roles below them, support sees only
 * their own. Filters can only narrow what the caller may already see.
 */
@Injectable()
export class ActivityLogService {
  constructor(private readonly prisma: PrismaService) {}

  async list(actor: RequestUser, query: Query): Promise<ActivityLogPage> {
    const rows = await this.prisma.activityLog.findMany({
      where: { AND: [this.visibleTo(actor), filters(query)] },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
      select: entrySelect,
    });
    const page = rows.slice(0, query.limit);
    return {
      entries: page.map(toEntry),
      nextCursor: rows.length > query.limit ? String(page[page.length - 1]?.id) : null,
    };
  }

  private visibleTo(actor: RequestUser): Prisma.ActivityLogWhereInput {
    if (actor.role === 'super_admin' || actor.role === 'admin') return {};
    const below = ADMIN_ROLES.filter((role) => canManageAdminRole(actor.role, role));
    if (below.length === 0) return { actorId: actor.id };
    return { OR: [{ actorId: actor.id }, { actor: { role: { in: below } } }] };
  }
}

function filters(q: Query): Prisma.ActivityLogWhereInput {
  return {
    ...(q.actorId && { actorId: q.actorId }),
    ...(q.action && { action: { startsWith: q.action } }),
    ...(q.targetType && { targetType: q.targetType }),
    ...(q.targetId && { targetId: q.targetId }),
    ...((q.from || q.to) && {
      createdAt: {
        ...(q.from && { gte: new Date(q.from) }),
        ...(q.to && { lte: new Date(q.to) }),
      },
    }),
    ...(q.cursor && { id: { lt: BigInt(q.cursor) } }),
  };
}

function toEntry(row: Row): ActivityLogEntry {
  return {
    id: String(row.id),
    createdAt: row.createdAt.toISOString(),
    action: row.action,
    actor: row.actor,
    targetType: row.targetType,
    targetId: row.targetId,
    before: row.before,
    after: row.after,
    ip: row.ip,
  };
}
