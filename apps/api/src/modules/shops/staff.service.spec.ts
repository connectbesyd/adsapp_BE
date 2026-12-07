import { ErrorCode } from '@adsapp/shared';
import * as argon2 from 'argon2';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import type { TokenService } from '../auth/tokens/token.service';
import { shopWithPackage } from '../../testing/package-row';
import { applyPackageStaffLimit, StaffService, usernameFromName } from './staff.service';

type CreateArgs = { data: { loginId: string; passwordHash: string; userId: string } };

describe('StaffService (S-18)', () => {
  let planCode: string;
  let maxStaff: number;
  let activeStaff: number;
  let takenLoginIds: string[];
  const user = {
    create: jest.fn().mockResolvedValue({ id: 'new-user' }),
    update: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  };
  const staffRow = (loginId: string) => ({
    id: 'st1',
    loginId,
    disabledAt: null,
    createdAt: new Date(),
    user: { name: 'Ravi Kumar', lastLoginAt: null },
  });
  const shopStaff = {
    count: jest.fn(() => Promise.resolve(activeStaff)),
    findUnique: jest.fn(({ where }: { where: { loginId: string } }) =>
      Promise.resolve(takenLoginIds.includes(where.loginId) ? { id: 'other' } : null),
    ),
    create: jest.fn(({ data }: CreateArgs) => Promise.resolve(staffRow(data.loginId))),
    update: jest.fn(() => Promise.resolve(staffRow('ravi@raj-textiles-4k2p'))),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    delete: jest.fn(),
    updateMany: jest.fn(),
  };
  const db = {
    user,
    shopStaff,
    shop: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ planCode, slug: 'raj-textiles-4k2p' })),
      // The shop's package, with the staff limit the admin set on it.
      findUnique: jest.fn(() =>
        Promise.resolve(shopWithPackage(planCode === 'free' ? 'free' : planCode, { maxStaff })),
      ),
    },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const tokens = { revokeAllForUser: jest.fn() };
  const service = new StaffService(
    prisma as unknown as PrismaService,
    tokens as unknown as TokenService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    planCode = 'basic';
    maxStaff = 1;
    activeStaff = 0;
    takenLoginIds = [];
  });

  describe('add', () => {
    it('is blocked on the Free plan with an upgrade hint', async () => {
      planCode = 'free';
      maxStaff = 0;
      const error = (await service
        .add('s1', 'owner', { name: 'Ravi' })
        .catch((e: unknown) => e)) as AppError;
      expect(error.code).toBe(ErrorCode.PLAN_LIMIT_REACHED);
      expect(error.details).toEqual({ resource: 'staff', limit: 0, plan: 'free', package: 'free' });
      expect(user.create).not.toHaveBeenCalled();
    });

    it('is blocked when the plan limit is used up, and locks the shop row first', async () => {
      activeStaff = 1;
      await expect(errorCode(service.add('s1', 'owner', { name: 'Ravi' }))).resolves.toBe(
        ErrorCode.PLAN_LIMIT_REACHED,
      );
      expect(db.$queryRaw).toHaveBeenCalled();
    });

    it('creates a new shop-only account with no phone or email, never touching another account', async () => {
      const result = await service.add('s1', 'owner', { name: 'Ravi Kumar' });

      expect(argOf(user.create)).toEqual({
        data: { name: 'Ravi Kumar', role: 'staff' },
        select: { id: true },
      });
      // No lookup or change of any existing account.
      expect(user.findUnique).not.toHaveBeenCalled();
      expect(user.findFirst).not.toHaveBeenCalled();
      expect(user.update).not.toHaveBeenCalled();

      const { data } = argOf<CreateArgs>(shopStaff.create);
      expect(data).toMatchObject({
        shopId: 's1',
        userId: 'new-user',
        addedById: 'owner',
        loginId: 'ravi@raj-textiles-4k2p',
      });
      expect(result.staff).toMatchObject({ loginId: 'ravi@raj-textiles-4k2p', status: 'active' });
      expect(result.staff).not.toHaveProperty('phone');
      expect(result.staff).not.toHaveProperty('email');
    });

    it('stores only a hash of the temporary password it returns', async () => {
      const { temporaryPassword } = await service.add('s1', 'owner', { name: 'Ravi' });
      const { data } = argOf<CreateArgs>(shopStaff.create);
      expect(temporaryPassword).toMatch(/^[A-Za-z2-9]{10}$/);
      expect(data.passwordHash).not.toContain(temporaryPassword);
      await expect(argon2.verify(data.passwordHash, temporaryPassword)).resolves.toBe(true);
    });

    it('adds a number when the username made from the name is taken', async () => {
      takenLoginIds = ['ravi@raj-textiles-4k2p', 'ravi2@raj-textiles-4k2p'];
      const result = await service.add('s1', 'owner', { name: 'Ravi' });
      expect(result.staff.loginId).toBe('ravi3@raj-textiles-4k2p');
    });

    it('uses the username the owner typed, and refuses it when taken', async () => {
      await service.add('s1', 'owner', { name: 'Ravi', username: 'counter1' });
      expect(argOf<CreateArgs>(shopStaff.create).data.loginId).toBe('counter1@raj-textiles-4k2p');

      takenLoginIds = ['counter1@raj-textiles-4k2p'];
      await expect(
        errorCode(service.add('s1', 'owner', { name: 'Anu', username: 'counter1' })),
      ).resolves.toBe(ErrorCode.STAFF_USERNAME_TAKEN);
    });
  });

  describe('usernameFromName', () => {
    it.each([
      ['Ravi Kumar', 'ravi'],
      ['  ANU  ', 'anu'],
      ['José', 'jose'],
      ['K. Suresh', 'suresh'],
      ['രവി', 'staff'],
      ['Abcdefghijklmnopqrstuvwxyz', 'abcdefghijklmnopqrst'],
    ])('%s → %s', (name, username) => {
      expect(usernameFromName(name)).toBe(username);
    });
  });

  describe('resetPassword', () => {
    it('sets a new temporary password, unlocks the login and ends its sessions', async () => {
      shopStaff.findFirst.mockResolvedValue({ id: 'st1', userId: 'u2' });
      const { temporaryPassword } = await service.resetPassword('s1', 'st1');

      const { data } = argOf<{ data: Record<string, unknown> & { passwordHash: string } }>(
        shopStaff.update,
      );
      expect(data).toMatchObject({
        mustChangePassword: true,
        failedAttempts: 0,
        lockedUntil: null,
      });
      await expect(argon2.verify(data.passwordHash, temporaryPassword)).resolves.toBe(true);
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u2');
    });

    it("can't reset another shop's staff", async () => {
      shopStaff.findFirst.mockResolvedValue(null);
      await expect(errorCode(service.resetPassword('s1', 'st9'))).resolves.toBe(
        ErrorCode.NOT_FOUND,
      );
      expect(shopStaff.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('deletes the login, marks only the staff account deleted and ends its sessions', async () => {
      shopStaff.findFirst.mockResolvedValue({ userId: 'u2' });
      await service.remove('s1', 'st1');
      expect(shopStaff.findFirst).toHaveBeenCalledWith({
        where: { id: 'st1', shopId: 's1' },
        select: { userId: true },
      });
      expect(shopStaff.delete).toHaveBeenCalledWith({ where: { id: 'st1' } });
      // The only account changed is the staff account itself.
      expect(user.update).toHaveBeenCalledTimes(1);
      expect(user.update).toHaveBeenCalledWith({
        where: { id: 'u2' },
        data: { status: 'deleted', deletedAt: expect.any(Date) as unknown },
      });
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

  describe("applyPackageStaffLimit (admin changes a package's staff limit)", () => {
    it('one statement for every shop on the package, never a query per shop', async () => {
      const db = {
        $queryRaw: jest
          .fn()
          .mockResolvedValue([{ enabled: true }, { enabled: true }, { enabled: false }]),
        shop: { findMany: jest.fn() },
        shopStaff: { findMany: jest.fn(), updateMany: jest.fn() },
      };
      await expect(applyPackageStaffLimit(db as unknown as PrismaService, 'pk1')).resolves.toEqual({
        enabled: 2,
        disabled: 1,
      });
      expect(db.$queryRaw).toHaveBeenCalledTimes(1);
      // The package id goes in as a bound parameter, never into the SQL text.
      const [sql, ...values] = db.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
      expect(values).toContain('pk1');
      expect(sql.join('?')).not.toContain('pk1');
      expect(db.shop.findMany).not.toHaveBeenCalled();
      expect(db.shopStaff.updateMany).not.toHaveBeenCalled();
    });
  });
});
