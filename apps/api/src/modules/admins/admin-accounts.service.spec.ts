import { ErrorCode, type UserRole } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import type { RequestUser } from '../auth/decorators';
import type { TokenService } from '../auth/tokens/token.service';
import { AdminAccountsService } from './admin-accounts.service';
import type { AdminSetupLinkService } from './admin-setup-link.service';

const actorOf = (role: UserRole, id = 'actor'): RequestUser => ({ id, role, sessionId: 's' });

const row = (role: string, extra: Record<string, unknown> = {}) => ({
  id: 'target',
  email: 'anu@adsapp.in',
  name: 'Anu',
  role,
  status: 'active',
  lastLoginAt: null,
  createdAt: new Date(),
  adminCredential: { passwordHash: 'hash', createdBy: null },
  ...extra,
});

describe('AdminAccountsService (A-02)', () => {
  let target: ReturnType<typeof row> | null;
  const user = {
    findUnique: jest.fn(),
    findFirst: jest.fn(() => Promise.resolve(target)),
    findMany: jest.fn().mockResolvedValue([]),
    create: jest.fn(({ data }: { data: { role: string } }) => Promise.resolve(row(data.role))),
    update: jest.fn(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve({ ...row('support'), ...data }),
    ),
  };
  const db = {
    user,
    adminCredential: { update: jest.fn() },
    activityLog: { create: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const tokens = { revokeAllForUser: jest.fn() };
  const links = {
    send: jest.fn().mockResolvedValue(true),
    consume: jest.fn(),
    revoke: jest.fn(),
  };
  const service = new AdminAccountsService(
    prisma as unknown as PrismaService,
    tokens as unknown as TokenService,
    links as unknown as AdminSetupLinkService,
    { consume: jest.fn() } as unknown as RateLimitService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const invite = (actor: UserRole, role: 'admin' | 'manager' | 'support') =>
    service.invite(actorOf(actor), { email: 'new@adsapp.in', name: 'New', role }, null);

  beforeEach(() => {
    jest.clearAllMocks();
    target = row('support');
    user.findUnique.mockResolvedValue(null);
  });

  describe('invite', () => {
    it('lets each level invite only the roles below it', async () => {
      await expect(invite('super_admin', 'admin')).resolves.toMatchObject({ emailSent: true });
      await expect(invite('admin', 'manager')).resolves.toBeDefined();
      await expect(invite('manager', 'support')).resolves.toBeDefined();

      await expect(errorCode(invite('admin', 'admin'))).resolves.toBe(ErrorCode.ROLE_NOT_ALLOWED);
      await expect(errorCode(invite('manager', 'manager'))).resolves.toBe(
        ErrorCode.ROLE_NOT_ALLOWED,
      );
      await expect(errorCode(invite('support', 'support'))).resolves.toBe(
        ErrorCode.ROLE_NOT_ALLOWED,
      );
      expect(user.create).toHaveBeenCalledTimes(3);
    });

    it('creates the account with no password, records who invited, logs it and emails a link', async () => {
      const result = await invite('manager', 'support');
      expect(argOf(user.create)).toMatchObject({
        data: { role: 'support', adminCredential: { create: { createdById: 'actor' } } },
      });
      expect(argOf(db.activityLog.create)).toMatchObject({
        data: { actorId: 'actor', action: 'admin.invite' },
      });
      expect(links.send).toHaveBeenCalledWith(expect.objectContaining({ id: 'target' }), 'invite');
      expect(result.account.status).toBe('active'); // mock row has a hash; real invites are 'invited'
    });

    it('refuses an email that is already an admin, or a customer/shop account', async () => {
      user.findUnique.mockResolvedValue({ role: 'manager' });
      await expect(errorCode(invite('admin', 'support'))).resolves.toBe(
        ErrorCode.ALREADY_REGISTERED,
      );
      user.findUnique.mockResolvedValue({ role: 'owner' });
      await expect(errorCode(invite('admin', 'support'))).resolves.toBe(ErrorCode.EMAIL_IN_USE);
      expect(user.create).not.toHaveBeenCalled();
    });
  });

  describe('managing an account', () => {
    it("can't touch your own account, a peer, someone above, or the super admin", async () => {
      target = row('manager', { id: 'actor' });
      await expect(
        errorCode(service.update(actorOf('manager'), 'actor', { name: 'x' }, null)),
      ).resolves.toBe(ErrorCode.ROLE_NOT_ALLOWED);

      for (const [actor, targetRole] of [
        ['admin', 'admin'],
        ['manager', 'admin'],
        ['admin', 'super_admin'],
        ['super_admin', 'super_admin'],
      ] as const) {
        target = row(targetRole);
        await expect(
          errorCode(service.setEnabled(actorOf(actor), 'target', false, null)),
        ).resolves.toBe(ErrorCode.ROLE_NOT_ALLOWED);
      }
      expect(user.update).not.toHaveBeenCalled();
    });

    it("can't promote someone to your own level or above", async () => {
      target = row('support');
      await expect(
        errorCode(service.update(actorOf('manager'), 'target', { role: 'manager' }, null)),
      ).resolves.toBe(ErrorCode.ROLE_NOT_ALLOWED);
      await expect(
        service.update(actorOf('admin'), 'target', { role: 'manager' }, null),
      ).resolves.toMatchObject({ role: 'manager' });
    });

    it('disabling logs the admin out at once and cancels their setup link', async () => {
      target = row('support');
      const account = await service.setEnabled(actorOf('manager'), 'target', false, null);
      expect(argOf(user.update)).toMatchObject({ data: { status: 'blocked' } });
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('target');
      expect(links.revoke).toHaveBeenCalledWith('target');
      expect(account.status).toBe('disabled');
    });

    it('sends an invite link before a password exists, a reset link after', async () => {
      target = row('support', { adminCredential: { passwordHash: null, createdBy: null } });
      await service.sendSetupLink(actorOf('manager'), 'target', null);
      expect(links.send).toHaveBeenLastCalledWith(expect.anything(), 'invite');
      target = row('support');
      await service.sendSetupLink(actorOf('manager'), 'target', null);
      expect(links.send).toHaveBeenLastCalledWith(expect.anything(), 'reset');
    });

    it('lists only the accounts below your role', async () => {
      await service.list(actorOf('admin'));
      expect(argOf(user.findMany)).toMatchObject({
        where: { role: { in: ['manager', 'support'] } },
      });
      await expect(service.list(actorOf('support'))).resolves.toMatchObject({
        assignableRoles: [],
      });
    });
  });

  describe('set password from the emailed link', () => {
    it('refuses an expired, used or replaced link', async () => {
      links.consume.mockResolvedValue(null);
      await expect(errorCode(service.setPassword('t'.repeat(40), 'pw', null))).resolves.toBe(
        ErrorCode.SETUP_LINK_INVALID,
      );
    });

    it('refuses a link for an account that was disabled after it was sent', async () => {
      links.consume.mockResolvedValue({ userId: 'target', purpose: 'invite' });
      user.findUnique.mockResolvedValue({
        role: 'support',
        status: 'blocked',
        emailVerifiedAt: null,
      });
      await expect(errorCode(service.setPassword('t'.repeat(40), 'pw', null))).resolves.toBe(
        ErrorCode.SETUP_LINK_INVALID,
      );
      expect(db.adminCredential.update).not.toHaveBeenCalled();
    });

    it('sets the password, verifies the email, logs it and ends old sessions', async () => {
      links.consume.mockResolvedValue({ userId: 'target', purpose: 'invite' });
      user.findUnique.mockResolvedValue({
        role: 'support',
        status: 'active',
        emailVerifiedAt: null,
      });
      await service.setPassword('t'.repeat(40), 'a-long-password-123', null);

      const { data } = argOf<{ data: { passwordHash: string } }>(db.adminCredential.update);
      expect(data.passwordHash).toMatch(/^\$argon2/);
      expect(user.update).toHaveBeenCalledWith({
        where: { id: 'target' },
        data: { emailVerifiedAt: expect.any(Date) as unknown },
      });
      expect(argOf(db.activityLog.create)).toMatchObject({
        data: { actorId: 'target', action: 'admin.invite_accepted' },
      });
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('target');
    });
  });
});
