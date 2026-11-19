import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import type { TokenService } from '../auth/tokens/token.service';
import { StaffService } from './staff.service';

type UserRow = {
  id: string;
  role: string;
  status: string;
  phone: string | null;
  email: string | null;
};

describe('StaffService (S-18)', () => {
  let planCode: string;
  let maxStaff: number;
  let activeStaff: number;
  let byPhone: UserRow | null;
  let byEmail: UserRow | null;
  const user = {
    findUnique: jest.fn(({ where }: { where: { phone?: string; email?: string } }) =>
      Promise.resolve(where.phone ? byPhone : byEmail),
    ),
    create: jest.fn().mockResolvedValue({ id: 'new-user' }),
    update: jest.fn(),
  };
  const shopStaff = {
    count: jest.fn(() => Promise.resolve(activeStaff)),
    create: jest.fn(({ data }: { data: { userId: string } }) =>
      Promise.resolve({
        id: 'st1',
        userId: data.userId,
        disabledAt: null,
        createdAt: new Date(),
        user: { name: null, phone: '+919000000002', email: null, lastLoginAt: null },
      }),
    ),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    delete: jest.fn(),
    updateMany: jest.fn(),
  };
  const db = {
    user,
    shopStaff,
    shop: { findUniqueOrThrow: jest.fn(() => Promise.resolve({ planCode })) },
    plan: { findUnique: jest.fn(() => Promise.resolve({ maxStaff })) },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const tokens = { revokeAllForUser: jest.fn() };
  const service = new StaffService(
    prisma as unknown as PrismaService,
    tokens as unknown as TokenService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const endUser = (row: Partial<UserRow> = {}): UserRow => ({
    id: 'u2',
    role: 'user',
    status: 'active',
    phone: '+919000000002',
    email: null,
    ...row,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    planCode = 'basic';
    maxStaff = 1;
    activeStaff = 0;
    byPhone = null;
    byEmail = null;
  });

  describe('add', () => {
    it('is blocked on the Free plan with an upgrade hint', async () => {
      planCode = 'free';
      maxStaff = 0;
      const error = (await service
        .add('s1', 'owner', { phone: '+919000000002' })
        .catch((e: unknown) => e)) as AppError;
      expect(error.code).toBe(ErrorCode.PLAN_LIMIT_REACHED);
      expect(error.details).toEqual({ resource: 'staff', limit: 0, plan: 'free' });
      expect(shopStaff.create).not.toHaveBeenCalled();
    });

    it('is blocked when the plan limit is used up, and locks the shop row first', async () => {
      activeStaff = 1;
      await expect(errorCode(service.add('s1', 'owner', { phone: '+919000000002' }))).resolves.toBe(
        ErrorCode.PLAN_LIMIT_REACHED,
      );
      expect(db.$queryRaw).toHaveBeenCalled();
    });

    it('creates a new staff account for an unknown phone', async () => {
      const member = await service.add('s1', 'owner', { phone: '+919000000002', name: 'Anu' });
      expect(argOf(user.create)).toEqual({
        data: { phone: '+919000000002', email: null, name: 'Anu', role: 'staff' },
        select: { id: true },
      });
      expect(argOf(shopStaff.create)).toMatchObject({
        data: { shopId: 's1', userId: 'new-user', addedById: 'owner' },
      });
      expect(member.status).toBe('active');
    });

    it('turns an existing end user into staff and adds the missing email', async () => {
      byPhone = endUser();
      await service.add('s1', 'owner', { phone: '+919000000002', email: 'anu@example.com' });
      expect(user.create).not.toHaveBeenCalled();
      expect(argOf(user.update)).toEqual({
        where: { id: 'u2' },
        data: { role: 'staff', email: 'anu@example.com' },
      });
    });

    it('refuses owners, admins, other staff, blocked users and mismatched contacts', async () => {
      for (const row of [
        endUser({ role: 'owner' }),
        endUser({ role: 'manager' }),
        endUser({ role: 'staff' }),
        endUser({ status: 'blocked' }),
      ]) {
        byPhone = row;
        await expect(
          errorCode(service.add('s1', 'owner', { phone: '+919000000002' })),
        ).resolves.toBe(ErrorCode.STAFF_NOT_ELIGIBLE);
      }
      byPhone = endUser();
      byEmail = endUser({ id: 'u3', email: 'x@example.com' });
      await expect(
        errorCode(service.add('s1', 'owner', { phone: '+919000000002', email: 'x@example.com' })),
      ).resolves.toBe(ErrorCode.STAFF_NOT_ELIGIBLE);
      expect(shopStaff.create).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it("ends the staff member's access at once", async () => {
      shopStaff.findFirst.mockResolvedValue({ userId: 'u2' });
      await service.remove('s1', 'st1');
      expect(shopStaff.findFirst).toHaveBeenCalledWith({
        where: { id: 'st1', shopId: 's1' },
        select: { userId: true },
      });
      expect(shopStaff.delete).toHaveBeenCalledWith({ where: { id: 'st1' } });
      expect(user.update).toHaveBeenCalledWith({ where: { id: 'u2' }, data: { role: 'user' } });
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u2');
    });

    it("can't remove another shop's staff", async () => {
      shopStaff.findFirst.mockResolvedValue(null);
      await expect(errorCode(service.remove('s1', 'st9'))).resolves.toBe(ErrorCode.NOT_FOUND);
      expect(shopStaff.delete).not.toHaveBeenCalled();
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
    });
  });

  describe('applyPlanLimit (downgrade disables, upgrade/renewal re-enables)', () => {
    const rows = (...disabled: boolean[]) =>
      disabled.map((d, i) => ({ id: `st${i + 1}`, disabledAt: d ? new Date() : null }));

    it('disables staff, without deleting them, when the plan drops to Free', async () => {
      maxStaff = 0;
      shopStaff.findMany.mockResolvedValue(rows(false));
      await expect(service.applyPlanLimit('s1')).resolves.toEqual({ enabled: 0, disabled: 1 });
      expect(shopStaff.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['st1'] } },
        data: { disabledAt: expect.any(Date) as unknown },
      });
      expect(shopStaff.delete).not.toHaveBeenCalled();
    });

    it('re-enables them when the shop is back on a plan with staff', async () => {
      maxStaff = 1;
      shopStaff.findMany.mockResolvedValue(rows(true));
      await expect(service.applyPlanLimit('s1')).resolves.toEqual({ enabled: 1, disabled: 0 });
      expect(shopStaff.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['st1'] } },
        data: { disabledAt: null },
      });
    });

    it('keeps the oldest logins when there are more than the plan allows', async () => {
      maxStaff = 1;
      shopStaff.findMany.mockResolvedValue(rows(true, false));
      await expect(service.applyPlanLimit('s1')).resolves.toEqual({ enabled: 1, disabled: 1 });
    });

    it('changes nothing when staff already match the plan', async () => {
      shopStaff.findMany.mockResolvedValue(rows(false));
      await expect(service.applyPlanLimit('s1')).resolves.toEqual({ enabled: 0, disabled: 0 });
      expect(shopStaff.updateMany).not.toHaveBeenCalled();
    });
  });
});
