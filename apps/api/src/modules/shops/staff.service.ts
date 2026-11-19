import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type addStaffSchema,
  DEFAULT_MAX_STAFF,
  ErrorCode,
  type StaffList,
  type StaffMember,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import type { PlanCode, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { TokenService } from '../auth/tokens/token.service';

type AddStaff = z.output<typeof addStaffSchema>;
type Tx = Prisma.TransactionClient;

const staffSelect = {
  id: true,
  userId: true,
  disabledAt: true,
  createdAt: true,
  user: { select: { name: true, phone: true, email: true, lastLoginAt: true } },
} as const;

type StaffRow = Prisma.ShopStaffGetPayload<{ select: typeof staffSelect }>;

const notEligible = (message: string) =>
  new AppError(ErrorCode.STAFF_NOT_ELIGIBLE, message, HttpStatus.CONFLICT);

/**
 * Staff logins (S-18). The owner adds a staff member by phone or email; the
 * staff member then logs in with that phone or email by OTP. At most
 * `Plan.maxStaff` active logins per shop. When the plan no longer allows them
 * (downgrade to Free) the newest are disabled, not deleted, and the billing
 * module's call to `applyPlanLimit` re-enables them after an upgrade or renewal.
 */
@Injectable()
export class StaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async list(shopId: string): Promise<StaffList> {
    const [rows, max] = await Promise.all([
      this.prisma.shopStaff.findMany({
        where: { shopId },
        orderBy: { createdAt: 'asc' },
        select: staffSelect,
      }),
      this.maxStaff(this.prisma, shopId),
    ]);
    const staff = rows.map(toStaffMember);
    return { staff, limit: { max, active: staff.filter((s) => s.status === 'active').length } };
  }

  async add(shopId: string, ownerId: string, input: AddStaff): Promise<StaffMember> {
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // Lock the shop so two parallel adds can't both pass the limit check.
        await tx.$queryRaw`SELECT 1 FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
        const max = await this.maxStaff(tx, shopId);
        const active = await tx.shopStaff.count({ where: { shopId, disabledAt: null } });
        if (active >= max) throw planLimitReached(max, await this.planCode(tx, shopId));

        const userId = await this.findOrCreateStaffUser(tx, input);
        return tx.shopStaff.create({
          data: { shopId, userId, addedById: ownerId },
          select: staffSelect,
        });
      });
      return toStaffMember(row);
    } catch (error) {
      // The same person was added by a parallel request.
      if (isUniqueViolation(error)) throw notEligible('This person is already a staff member.');
      throw error;
    }
  }

  /** Ends the staff member's access at once: row deleted, role back to user, sessions revoked. */
  async remove(shopId: string, staffId: string): Promise<void> {
    const userId = await this.prisma.$transaction(async (tx) => {
      const row = await tx.shopStaff.findFirst({
        where: { id: staffId, shopId },
        select: { userId: true },
      });
      if (!row) {
        throw new AppError(ErrorCode.NOT_FOUND, 'Staff member not found.', HttpStatus.NOT_FOUND);
      }
      await tx.shopStaff.delete({ where: { id: staffId } });
      await tx.user.update({ where: { id: row.userId }, data: { role: 'user' } });
      return row.userId;
    });
    await this.tokens.revokeAllForUser(userId);
  }

  /**
   * Makes the shop's staff logins match its plan: the oldest `maxStaff` are
   * active, the rest disabled. The billing module calls this whenever
   * `Shop.planCode` changes (downgrade, upgrade, renewal after a lapse).
   */
  async applyPlanLimit(
    shopId: string,
    db: Tx | PrismaService = this.prisma,
  ): Promise<{ enabled: number; disabled: number }> {
    const max = await this.maxStaff(db, shopId);
    const rows = await db.shopStaff.findMany({
      where: { shopId },
      orderBy: { createdAt: 'asc' },
      select: { id: true, disabledAt: true },
    });
    const keep = rows.slice(0, max);
    const drop = rows.slice(max);
    const toEnable = keep.filter((r) => r.disabledAt !== null).map((r) => r.id);
    const toDisable = drop.filter((r) => r.disabledAt === null).map((r) => r.id);

    if (toEnable.length > 0) {
      await db.shopStaff.updateMany({
        where: { id: { in: toEnable } },
        data: { disabledAt: null },
      });
    }
    if (toDisable.length > 0) {
      await db.shopStaff.updateMany({
        where: { id: { in: toDisable } },
        data: { disabledAt: new Date() },
      });
    }
    return { enabled: toEnable.length, disabled: toDisable.length };
  }

  /**
   * The account for this phone/email: an existing end user becomes staff, or
   * a new account is created (verified and consented at its first OTP login).
   */
  private async findOrCreateStaffUser(tx: Tx, input: AddStaff): Promise<string> {
    const select = { id: true, role: true, status: true, phone: true, email: true } as const;
    const byPhone = input.phone
      ? await tx.user.findUnique({ where: { phone: input.phone }, select })
      : null;
    const byEmail = input.email
      ? await tx.user.findUnique({ where: { email: input.email }, select })
      : null;
    if (byPhone && byEmail && byPhone.id !== byEmail.id) {
      throw notEligible('This phone number and email belong to different Adsapp accounts.');
    }

    const existing = byPhone ?? byEmail;
    if (!existing) {
      const user = await tx.user.create({
        data: {
          phone: input.phone ?? null,
          email: input.email ?? null,
          name: input.name ?? null,
          role: 'staff',
        },
        select: { id: true },
      });
      return user.id;
    }

    if (existing.role === 'staff') throw notEligible('This person is already staff of a shop.');
    if (existing.role !== 'user') {
      throw notEligible('This account belongs to a shop owner or Adsapp admin.');
    }
    if (existing.status !== 'active') throw notEligible('This account is blocked.');

    await tx.user.update({
      where: { id: existing.id },
      data: {
        role: 'staff',
        // Fill in the contact the owner gave if the account doesn't have one yet.
        ...(input.phone && !existing.phone && { phone: input.phone }),
        ...(input.email && !existing.email && { email: input.email }),
      },
    });
    return existing.id;
  }

  private async planCode(db: Tx | PrismaService, shopId: string): Promise<PlanCode> {
    const shop = await db.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { planCode: true },
    });
    return shop.planCode;
  }

  /** Plan.maxStaff for the shop's current plan (admin-editable); defaults if the plan row is missing. */
  private async maxStaff(db: Tx | PrismaService, shopId: string): Promise<number> {
    const code = await this.planCode(db, shopId);
    const plan = await db.plan.findUnique({ where: { code }, select: { maxStaff: true } });
    return plan?.maxStaff ?? DEFAULT_MAX_STAFF[code];
  }
}

function planLimitReached(limit: number, plan: PlanCode): AppError {
  return new AppError(
    ErrorCode.PLAN_LIMIT_REACHED,
    limit === 0
      ? 'Staff logins need the Basic or Premium plan.'
      : `Your plan allows ${limit} staff login${limit === 1 ? '' : 's'}. Upgrade or remove one first.`,
    HttpStatus.FORBIDDEN,
    { resource: 'staff', limit, plan },
  );
}

function toStaffMember(row: StaffRow): StaffMember {
  return {
    id: row.id,
    userId: row.userId,
    name: row.user.name,
    phone: row.user.phone,
    email: row.user.email,
    status: row.disabledAt ? 'disabled' : 'active',
    hasLoggedIn: row.user.lastLoginAt !== null,
    addedAt: row.createdAt.toISOString(),
  };
}
