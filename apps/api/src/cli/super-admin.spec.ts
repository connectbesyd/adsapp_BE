import type { PrismaClient } from '../generated/prisma/client';
import { argOf } from '../testing/mock-args';
import { SuperAdminError, upsertSuperAdmin } from './super-admin';

type Row = { id: string; email?: string; role?: string } | null;

describe('upsertSuperAdmin: the server script (A-02)', () => {
  let current: Row;
  let byEmail: Row;
  const user = {
    findFirst: jest.fn(() => Promise.resolve(current)),
    findUnique: jest.fn(() => Promise.resolve(byEmail)),
    create: jest.fn().mockResolvedValue({ id: 'new' }),
    update: jest.fn(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id })),
  };
  const tx = { user, session: { updateMany: jest.fn() }, activityLog: { create: jest.fn() } };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  const run = (input: Partial<Parameters<typeof upsertSuperAdmin>[1]> = {}) =>
    upsertSuperAdmin(prisma as unknown as PrismaClient, {
      email: 'boss@adsapp.in',
      password: 'a-long-password-123',
      replace: false,
      ...input,
    });
  const actions = () =>
    tx.activityLog.create.mock.calls.map(
      (c: unknown[]) => (c[0] as { data: { action: string; actorId: null } }).data,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    current = null;
    byEmail = null;
  });

  it('creates the super admin when there is none, logged as the server script', async () => {
    await expect(run()).resolves.toEqual({ outcome: 'created', userId: 'new' });
    expect(argOf(user.create)).toMatchObject({
      data: { email: 'boss@adsapp.in', role: 'super_admin' },
    });
    expect(actions()).toEqual([
      expect.objectContaining({ action: 'admin.super_admin.created', actorId: null }),
    ]);
  });

  it('refuses a second super admin', async () => {
    current = { id: 'sa1', email: 'first@adsapp.in' };
    await expect(run()).rejects.toThrow(SuperAdminError);
    expect(user.create).not.toHaveBeenCalled();
    expect(user.update).not.toHaveBeenCalled();
  });

  it("resets the super admin's password with the same email and ends its sessions", async () => {
    current = { id: 'sa1', email: 'boss@adsapp.in' };
    byEmail = { id: 'sa1', role: 'super_admin' };
    await expect(run()).resolves.toEqual({ outcome: 'password_reset', userId: 'sa1' });
    expect(tx.session.updateMany).toHaveBeenCalledWith({
      where: { userId: 'sa1', revokedAt: null },
      data: { revokedAt: expect.any(Date) as unknown },
    });
  });

  it('hands over with replace: the old super admin is blocked and logged out first', async () => {
    current = { id: 'sa1', email: 'first@adsapp.in' };
    await expect(run({ replace: true })).resolves.toEqual({ outcome: 'replaced', userId: 'new' });
    expect(user.update).toHaveBeenCalledWith({ where: { id: 'sa1' }, data: { status: 'blocked' } });
    expect(user.update.mock.invocationCallOrder[0]).toBeLessThan(
      user.create.mock.invocationCallOrder[0]!,
    );
    expect(actions().map((a) => a.action)).toEqual([
      'admin.super_admin.replaced',
      'admin.super_admin.replaced',
    ]);
  });

  it('refuses a customer or shop email, and a short password', async () => {
    byEmail = { id: 'u1', role: 'owner' };
    await expect(run()).rejects.toThrow(/owner account/);
    byEmail = null;
    await expect(run({ password: 'short' })).rejects.toThrow(/at least 12/);
    expect(user.create).not.toHaveBeenCalled();
  });
});
