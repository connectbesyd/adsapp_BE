import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type addStaffSchema,
  DEFAULT_MAX_STAFF,
  ErrorCode,
  STAFF_USERNAME_MAX_LENGTH,
  type StaffCredentials,
  type StaffList,
  type StaffMember,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import type { PlanCode, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { hashPassword, temporaryPassword } from '../auth/staff-password';
import { TokenService } from '../auth/tokens/token.service';

type AddStaff = z.output<typeof addStaffSchema>;
type Tx = Prisma.TransactionClient;

const staffSelect = {
  id: true,
  loginId: true,
  disabledAt: true,
  createdAt: true,
  user: { select: { name: true, lastLoginAt: true } },
} as const;

type StaffRow = Prisma.ShopStaffGetPayload<{ select: typeof staffSelect }>;

const usernameTaken = () =>
  new AppError(
    ErrorCode.STAFF_USERNAME_TAKEN,
    'Another staff login of your shop already uses this name. Pick a different one.',
    HttpStatus.CONFLICT,
    { field: 'username' },
  );

const staffNotFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Staff member not found.', HttpStatus.NOT_FOUND);

/**
 * Staff logins (S-18). A staff login is a shop-only account: the owner gives a
 * name, the server makes the login ID ("ravi@<shop slug>") and a temporary
 * password, shown to the owner once. It has no phone or email and is never
 * linked to anyone's own customer account, so adding, resetting or removing
 * staff can't touch a customer account.
 *
 * At most `Plan.maxStaff` active logins per shop. When the plan no longer
 * allows them (downgrade to Free) the newest are disabled, not deleted, and
 * the billing module's call to `applyPlanLimit` re-enables them after an
 * upgrade or renewal.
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

  async add(shopId: string, ownerId: string, input: AddStaff): Promise<StaffCredentials> {
    const password = temporaryPassword();
    const passwordHash = await hashPassword(password);
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        // Lock the shop so two parallel adds can't both pass the limit check.
        await tx.$queryRaw`SELECT 1 FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
        const max = await this.maxStaff(tx, shopId);
        const active = await tx.shopStaff.count({ where: { shopId, disabledAt: null } });
        if (active >= max) throw planLimitReached(max, await this.planCode(tx, shopId));

        const { slug } = await tx.shop.findUniqueOrThrow({
          where: { id: shopId },
          select: { slug: true },
        });
        const loginId = await this.pickLoginId(tx, slug, input);
        // A new account every time: no phone, no email, never an existing user.
        const user = await tx.user.create({
          data: { name: input.name, role: 'staff' },
          select: { id: true },
        });
        return tx.shopStaff.create({
          data: { shopId, userId: user.id, addedById: ownerId, loginId, passwordHash },
          select: staffSelect,
        });
      });
      return { staff: toStaffMember(row), temporaryPassword: password };
    } catch (error) {
      // A parallel add took the same login ID.
      if (isUniqueViolation(error)) throw usernameTaken();
      throw error;
    }
  }

  /**
   * New temporary password for a staff login (forgotten password). Unlocks it,
   * asks for a new password at the next login and ends its sessions.
   */
  async resetPassword(shopId: string, staffId: string): Promise<StaffCredentials> {
    const row = await this.prisma.shopStaff.findFirst({
      where: { id: staffId, shopId },
      select: { id: true, userId: true },
    });
    if (!row) throw staffNotFound();

    const password = temporaryPassword();
    const updated = await this.prisma.shopStaff.update({
      where: { id: row.id },
      data: {
        passwordHash: await hashPassword(password),
        mustChangePassword: true,
        failedAttempts: 0,
        lockedUntil: null,
        passwordChangedAt: new Date(),
      },
      select: staffSelect,
    });
    await this.tokens.revokeAllForUser(row.userId);
    return { staff: toStaffMember(updated), temporaryPassword: password };
  }

  /**
   * Ends the login at once: the staff row (with the login ID and password) is
   * deleted, the account is marked deleted and its sessions end. The account
   * row stays so past redemptions and orders still show who handled them.
   */
  async remove(shopId: string, staffId: string): Promise<void> {
    const userId = await this.prisma.$transaction(async (tx) => {
      const row = await tx.shopStaff.findFirst({
        where: { id: staffId, shopId },
        select: { userId: true },
      });
      if (!row) throw staffNotFound();
      await tx.shopStaff.delete({ where: { id: staffId } });
      await tx.user.update({
        where: { id: row.userId },
        data: { status: 'deleted', deletedAt: new Date() },
      });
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
    return applyStaffPlanLimit(db, shopId);
  }

  /**
   * "<username>@<slug>". A username the owner typed must be free in the shop;
   * one made from the name gets a number when taken ("ravi2", "ravi3", …).
   */
  private async pickLoginId(tx: Tx, slug: string, input: AddStaff): Promise<string> {
    const free = async (username: string) => {
      const loginId = `${username}@${slug}`;
      const taken = await tx.shopStaff.findUnique({ where: { loginId }, select: { id: true } });
      return taken ? null : loginId;
    };

    if (input.username) {
      const loginId = await free(input.username);
      if (!loginId) throw usernameTaken();
      return loginId;
    }

    const base = usernameFromName(input.name);
    for (let n = 1; n <= 50; n++) {
      const suffix = n === 1 ? '' : String(n);
      const loginId = await free(base.slice(0, STAFF_USERNAME_MAX_LENGTH - suffix.length) + suffix);
      if (loginId) return loginId;
    }
    throw usernameTaken();
  }

  private planCode(db: Tx | PrismaService, shopId: string): Promise<PlanCode> {
    return shopPlanCode(db, shopId);
  }

  private maxStaff(db: Tx | PrismaService, shopId: string): Promise<number> {
    return maxStaffFor(db, shopId);
  }
}

/**
 * Makes a shop's staff logins match its plan (S-18): the oldest `maxStaff`
 * are active, the rest disabled. Billing calls this (inside its transaction)
 * whenever `Shop.planCode` changes. A plain function so the worker can use it.
 */
export async function applyStaffPlanLimit(
  db: Tx | PrismaService,
  shopId: string,
): Promise<{ enabled: number; disabled: number }> {
  const max = await maxStaffFor(db, shopId);
  const rows = await db.shopStaff.findMany({
    where: { shopId },
    orderBy: { createdAt: 'asc' },
    select: { id: true, disabledAt: true },
  });
  const toEnable = rows
    .slice(0, max)
    .filter((r) => r.disabledAt !== null)
    .map((r) => r.id);
  const toDisable = rows
    .slice(max)
    .filter((r) => r.disabledAt === null)
    .map((r) => r.id);

  if (toEnable.length > 0) {
    await db.shopStaff.updateMany({ where: { id: { in: toEnable } }, data: { disabledAt: null } });
  }
  if (toDisable.length > 0) {
    await db.shopStaff.updateMany({
      where: { id: { in: toDisable } },
      data: { disabledAt: new Date() },
    });
  }
  return { enabled: toEnable.length, disabled: toDisable.length };
}

async function shopPlanCode(db: Tx | PrismaService, shopId: string): Promise<PlanCode> {
  const shop = await db.shop.findUniqueOrThrow({
    where: { id: shopId },
    select: { planCode: true },
  });
  return shop.planCode;
}

/** Plan.maxStaff for the shop's current plan (admin-editable); defaults if the plan row is missing. */
async function maxStaffFor(db: Tx | PrismaService, shopId: string): Promise<number> {
  const code = await shopPlanCode(db, shopId);
  const plan = await db.plan.findUnique({ where: { code }, select: { maxStaff: true } });
  return plan?.maxStaff ?? DEFAULT_MAX_STAFF[code];
}

/** "Ravi Kumar" → "ravi", "K. Suresh" → "suresh"; names with no Latin letters → "staff". */
export function usernameFromName(name: string): string {
  const word = name
    .normalize('NFKD')
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .find((w) => /^[a-z][a-z0-9]/.test(w)); // skips initials
  return word ? word.slice(0, STAFF_USERNAME_MAX_LENGTH) : 'staff';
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
    name: row.user.name,
    loginId: row.loginId,
    status: row.disabledAt ? 'disabled' : 'active',
    hasLoggedIn: row.user.lastLoginAt !== null,
    addedAt: row.createdAt.toISOString(),
  };
}
