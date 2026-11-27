import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AdminUserDetail,
  type AdminUserPage,
  type adminUserQuerySchema,
  type AdminUserSummary,
  ErrorCode,
  maskEmail,
  maskPhone,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import { TokenService } from '../auth/tokens/token.service';
import { claimStatus } from '../coupons/claims.service';
import { anonymizeUser } from '../profile/account-deletion';

type Query = z.output<typeof adminUserQuerySchema>;

/** The admin panel manages customer, owner and staff accounts here; admins are in /admin/accounts. */
const MANAGED_ROLES = ['user', 'owner', 'staff'] as const;

const summarySelect = {
  id: true,
  name: true,
  phone: true,
  email: true,
  role: true,
  status: true,
  canReport: true,
  lastLoginAt: true,
  createdAt: true,
  shop: { select: { id: true, name: true } },
} satisfies Prisma.UserSelect;

type SummaryRow = Prisma.UserGetPayload<{ select: typeof summarySelect }>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'User not found.', HttpStatus.NOT_FOUND);

/**
 * Customers, owners and staff in the admin panel (A-12): search, look at
 * their orders, coupons and follows, block or unblock, delete on request,
 * and give back the report option. Support sees masked contacts (rule 13).
 */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async list(actor: RequestUser, q: Query): Promise<AdminUserPage> {
    const term = q.q?.trim();
    const rows = await this.prisma.user.findMany({
      where: {
        role: q.role ?? { in: [...MANAGED_ROLES] },
        ...(q.status && { status: q.status }),
        ...(term && {
          OR: [
            { name: { contains: term, mode: 'insensitive' } },
            { phone: { contains: term.replace(/[\s-]/g, '') } },
            { email: { contains: term.toLowerCase() } },
          ],
        }),
        ...(q.cursor && { id: { lt: q.cursor } }),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      select: summarySelect,
    });
    const page = rows.slice(0, q.limit);
    return {
      users: page.map((u) => toSummary(u, actor)),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async detail(actor: RequestUser, id: string): Promise<AdminUserDetail> {
    const user = await this.managed(id);
    const [orders, coupons, follows, reports, recentOrders, recentCoupons, followed] =
      await Promise.all([
        this.prisma.order.count({ where: { userId: id } }),
        this.prisma.couponClaim.count({ where: { userId: id } }),
        this.prisma.follow.count({ where: { userId: id } }),
        this.prisma.report.count({ where: { reporterId: id } }),
        this.prisma.order.findMany({
          where: { userId: id },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            number: true,
            status: true,
            total: true,
            createdAt: true,
            shop: { select: { name: true } },
          },
        }),
        this.prisma.couponClaim.findMany({
          where: { userId: id },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: {
            id: true,
            code: true,
            status: true,
            expiresAt: true,
            createdAt: true,
            shop: { select: { name: true } },
            coupon: { select: { offer: { select: { title: true } } } },
          },
        }),
        this.prisma.follow.findMany({
          where: { userId: id },
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: { shop: { select: { id: true, name: true } } },
        }),
      ]);
    return {
      ...toSummary(user, actor),
      counts: { orders, coupons, follows, reports },
      recentOrders: recentOrders.map((o) => ({
        id: o.id,
        number: Number(o.number),
        status: o.status,
        total: o.total,
        shopName: o.shop.name,
        createdAt: o.createdAt.toISOString(),
      })),
      recentCoupons: recentCoupons.map((c) => ({
        claimId: c.id,
        code: c.code,
        status: claimStatus(c),
        offerTitle: c.coupon.offer.title,
        shopName: c.shop.name,
        createdAt: c.createdAt.toISOString(),
      })),
      follows: followed.map((f) => ({ shopId: f.shop.id, name: f.shop.name })),
    };
  }

  /** Blocked accounts can't log in or use the API; their sessions end now. */
  async setBlocked(
    actor: RequestUser,
    id: string,
    blocked: boolean,
    reason: string,
    ip: string | null,
  ): Promise<AdminUserDetail> {
    const user = await this.managed(id);
    if (user.status === 'deleted') throw deleted();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { status: blocked ? 'blocked' : 'active' } });
      await logActivity(tx, {
        actorId: actor.id,
        action: blocked ? 'user.block' : 'user.unblock',
        targetType: 'user',
        targetId: id,
        before: { status: user.status },
        after: { status: blocked ? 'blocked' : 'active', reason },
        ip,
      });
    });
    if (blocked) await this.tokens.revokeAllForUser(id);
    return this.detail(actor, id);
  }

  /** Delete on the user's request (U-20): same as deleting from the app. Not for shop owners. */
  async remove(actor: RequestUser, id: string, reason: string, ip: string | null): Promise<void> {
    const user = await this.managed(id);
    if (user.status === 'deleted') throw deleted();
    if (user.shop) {
      throw new AppError(
        ErrorCode.ACCOUNT_DELETE_BLOCKED,
        'This account owns a shop. Close the shop first.',
        HttpStatus.CONFLICT,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await anonymizeUser(tx, id);
      await logActivity(tx, {
        actorId: actor.id,
        action: 'user.delete',
        targetType: 'user',
        targetId: id,
        before: { role: user.role, status: user.status },
        after: { status: 'deleted', reason },
        ip,
      });
    });
    await this.tokens.revokeAllForUser(id);
  }

  async setReportOption(
    actor: RequestUser,
    id: string,
    allowed: boolean,
    ip: string | null,
  ): Promise<AdminUserDetail> {
    const user = await this.managed(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id }, data: { canReport: allowed } });
      await logActivity(tx, {
        actorId: actor.id,
        action: 'user.report_option',
        targetType: 'user',
        targetId: id,
        before: { canReport: user.canReport },
        after: { canReport: allowed },
        ip,
      });
    });
    return this.detail(actor, id);
  }

  private async managed(id: string): Promise<SummaryRow> {
    const user = await this.prisma.user.findUnique({ where: { id }, select: summarySelect });
    if (!user || !(MANAGED_ROLES as readonly string[]).includes(user.role)) throw notFound();
    return user;
  }
}

function toSummary(u: SummaryRow, actor: RequestUser): AdminUserSummary {
  const masked = actor.role === 'support';
  return {
    id: u.id,
    name: u.name,
    phone: masked ? maskPhone(u.phone) : u.phone,
    email: masked ? maskEmail(u.email) : u.email,
    role: u.role,
    status: u.status,
    canReport: u.canReport,
    shop: u.shop,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  };
}

function deleted(): AppError {
  return new AppError(ErrorCode.CONFLICT, 'This account was deleted.', HttpStatus.CONFLICT);
}
