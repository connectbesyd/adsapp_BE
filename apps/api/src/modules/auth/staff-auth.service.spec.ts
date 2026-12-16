import { ErrorCode } from '@adsapp/shared';
import * as argon2 from 'argon2';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import { STAFF_LOCKOUT } from './auth.constants';
import { StaffAuthService } from './staff-auth.service';
import type { TokenService } from './tokens/token.service';

const LOGIN_ID = 'ravi@raj-textiles-4k2p';
const TEMP = 'K7mPq2Xr9a';
const OWN = 'my-own-password';
const client = { ip: '1.2.3.4', userAgent: 'jest' };

type UpdateArgs = { data: Record<string, unknown> };

describe('StaffAuthService (S-18)', () => {
  let tempHash: string;
  let ownHash: string;
  const prisma = {
    shopStaff: { findUnique: jest.fn(), update: jest.fn() },
    user: { update: jest.fn() },
  };
  const tokens = {
    issue: jest.fn().mockResolvedValue({
      accessToken: 'at',
      expiresIn: 900,
      refreshToken: 'rt',
      refreshExpiresAt: new Date(),
      userId: 'u-staff',
    }),
    revokeAllForUser: jest.fn(),
  };
  const rateLimit = {
    consumePerIp: jest.fn(),
    peek: jest.fn(),
    hit: jest.fn(),
    reset: jest.fn(),
  };
  let service: StaffAuthService;
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  const staff = (row: Record<string, unknown> = {}, user: Record<string, unknown> = {}) => ({
    id: 'st1',
    passwordHash: ownHash,
    mustChangePassword: false,
    failedAttempts: 0,
    lockedUntil: null,
    disabledAt: null,
    passwordChangedAt: null,
    user: {
      id: 'u-staff',
      role: 'staff',
      name: 'Ravi',
      phone: null,
      email: null,
      status: 'active',
      consentAt: new Date(),
      ...user,
    },
    ...row,
  });

  beforeAll(async () => {
    [tempHash, ownHash] = await Promise.all([argon2.hash(TEMP), argon2.hash(OWN)]);
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.shopStaff.update.mockResolvedValue({ failedAttempts: 1 });
    rateLimit.peek.mockResolvedValue({ count: 0, retryAfter: 0 });
    service = new StaffAuthService(
      prisma as unknown as PrismaService,
      tokens as unknown as TokenService,
      rateLimit as unknown as RateLimitService,
    );
    await service.onModuleInit();
  });

  it('logs in with the right login ID and password, and is rate limited per IP', async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(staff());
    const outcome = await service.login({ loginId: LOGIN_ID, password: OWN }, client);
    expect(rateLimit.consumePerIp).toHaveBeenCalledWith('staff-login', client.ip, {
      limit: 30,
      windowSeconds: 600,
      perNetwork: true,
    });
    expect(prisma.shopStaff.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { loginId: LOGIN_ID } }),
    );
    expect(outcome.result.user).toEqual({
      id: 'u-staff',
      role: 'staff',
      name: 'Ravi',
      phone: null,
      email: null,
    });
    expect(tokens.issue).toHaveBeenCalled();
  });

  it('answers the same for an unknown login ID and a wrong password', async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(null);
    const unknown = (await service
      .login({ loginId: 'nobody@x', password: OWN }, client)
      .catch((e: unknown) => e)) as AppError;

    prisma.shopStaff.findUnique.mockResolvedValue(staff());
    const wrong = (await service
      .login({ loginId: LOGIN_ID, password: 'wrong-password' }, client)
      .catch((e: unknown) => e)) as AppError;

    expect(unknown.code).toBe(ErrorCode.INVALID_CREDENTIALS);
    expect(wrong.code).toBe(ErrorCode.INVALID_CREDENTIALS);
    expect(unknown.message).toBe(wrong.message);
    expect(unknown.getStatus()).toBe(wrong.getStatus());
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it(`locks only that IP for 15 minutes after ${STAFF_LOCKOUT.MAX_FAILED_PER_IP} wrong passwords`, async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(staff());
    await expect(
      errorCode(service.login({ loginId: LOGIN_ID, password: 'wrong' }, client)),
    ).resolves.toBe(ErrorCode.INVALID_CREDENTIALS);
    expect(rateLimit.hit).toHaveBeenCalledWith(
      'staff-fail:st1:0:1.2.3.4',
      STAFF_LOCKOUT.MAX_FAILED_PER_IP,
      STAFF_LOCKOUT.LOCK_SECONDS,
    );

    rateLimit.peek.mockResolvedValue({
      count: STAFF_LOCKOUT.MAX_FAILED_PER_IP,
      retryAfter: 600,
    });
    const error = (await service
      .login({ loginId: LOGIN_ID, password: OWN }, client)
      .catch((e: unknown) => e)) as AppError;
    expect(error.code).toBe(ErrorCode.ACCOUNT_LOCKED);
    expect((error.details as { retryAfter: number }).retryAfter).toBe(600);
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('does not lock the login ID because of wrong passwords from another IP', async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(staff());
    rateLimit.peek.mockImplementation((key: string) =>
      Promise.resolve(
        key.endsWith(':9.9.9.9')
          ? { count: STAFF_LOCKOUT.MAX_FAILED_PER_IP, retryAfter: 600 }
          : { count: 0, retryAfter: 0 },
      ),
    );
    await expect(
      service.login({ loginId: LOGIN_ID, password: OWN }, client),
    ).resolves.toBeDefined();
  });

  it(`locks the login ID for 15 minutes at the ${STAFF_LOCKOUT.MAX_FAILED_PASSWORDS}th wrong password from all IPs`, async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(
      staff({ failedAttempts: STAFF_LOCKOUT.MAX_FAILED_PASSWORDS - 1 }),
    );
    prisma.shopStaff.update.mockResolvedValueOnce({
      failedAttempts: STAFF_LOCKOUT.MAX_FAILED_PASSWORDS,
    });
    await expect(
      errorCode(service.login({ loginId: LOGIN_ID, password: 'wrong' }, client)),
    ).resolves.toBe(ErrorCode.INVALID_CREDENTIALS);

    const lock = argOf<UpdateArgs>(prisma.shopStaff.update, 1);
    expect(lock.data.failedAttempts).toBe(0);
    const until = (lock.data.lockedUntil as Date).getTime() - Date.now();
    expect(until).toBeGreaterThan(14 * 60 * 1000);
    expect(until).toBeLessThanOrEqual(15 * 60 * 1000);
  });

  it('refuses a locked login even with the right password, with a retry time', async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(
      staff({ lockedUntil: new Date(Date.now() + 60_000) }),
    );
    const error = (await service
      .login({ loginId: LOGIN_ID, password: OWN }, client)
      .catch((e: unknown) => e)) as AppError;
    expect(error.code).toBe(ErrorCode.ACCOUNT_LOCKED);
    expect((error.details as { retryAfter: number }).retryAfter).toBeGreaterThan(0);
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('clears the wrong-password count after a correct password', async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(staff({ failedAttempts: 3 }));
    await service.login({ loginId: LOGIN_ID, password: OWN }, client);
    expect(rateLimit.reset).toHaveBeenCalledWith('staff-fail:st1:0:1.2.3.4');
    expect(prisma.shopStaff.update).toHaveBeenCalledWith({
      where: { id: 'st1' },
      data: { failedAttempts: 0, lockedUntil: null },
    });
  });

  describe('temporary password', () => {
    beforeEach(() => {
      prisma.shopStaff.findUnique.mockResolvedValue(
        staff({ passwordHash: tempHash, mustChangePassword: true }, { consentAt: null }),
      );
    });

    it('asks for a new password before logging in', async () => {
      await expect(
        errorCode(service.login({ loginId: LOGIN_ID, password: TEMP }, client)),
      ).resolves.toBe(ErrorCode.PASSWORD_CHANGE_REQUIRED);
      expect(tokens.issue).not.toHaveBeenCalled();
    });

    it("doesn't ask before the temporary password itself is checked", async () => {
      await expect(
        errorCode(service.login({ loginId: LOGIN_ID, password: 'guess' }, client)),
      ).resolves.toBe(ErrorCode.INVALID_CREDENTIALS);
    });

    it('saves the new password, records consent and logs in', async () => {
      const outcome = await service.login(
        { loginId: LOGIN_ID, password: TEMP, newPassword: OWN, consent: true },
        client,
      );
      const { data } = argOf<UpdateArgs>(prisma.shopStaff.update);
      expect(data.mustChangePassword).toBe(false);
      await expect(argon2.verify(data.passwordHash as string, OWN)).resolves.toBe(true);
      expect(argOf<UpdateArgs>(prisma.user.update).data).toEqual({
        lastLoginAt: expect.any(Date) as unknown,
        consentAt: expect.any(Date) as unknown,
      });
      expect(outcome.result.isNewUser).toBe(true);
    });

    it('refuses the temporary password as the new one', async () => {
      await expect(
        errorCode(
          service.login(
            { loginId: LOGIN_ID, password: TEMP, newPassword: TEMP, consent: true },
            client,
          ),
        ),
      ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
    });
  });

  it('tells a paused staff member why, after the right password', async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(staff({ disabledAt: new Date() }));
    await expect(
      errorCode(service.login({ loginId: LOGIN_ID, password: OWN }, client)),
    ).resolves.toBe(ErrorCode.STAFF_DISABLED);
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('refuses a blocked or deleted account', async () => {
    prisma.shopStaff.findUnique.mockResolvedValue(staff({}, { status: 'deleted' }));
    await expect(
      errorCode(service.login({ loginId: LOGIN_ID, password: OWN }, client)),
    ).resolves.toBe(ErrorCode.ACCOUNT_BLOCKED);
  });

  describe('changePassword', () => {
    it('needs the current password', async () => {
      prisma.shopStaff.findUnique.mockResolvedValue(staff());
      await expect(
        errorCode(service.changePassword('u-staff', 'wrong', 'new-password-1', client)),
      ).resolves.toBe(ErrorCode.INVALID_CREDENTIALS);
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
    });

    it('saves it, logs out every device and starts a new session', async () => {
      prisma.shopStaff.findUnique.mockResolvedValue(staff());
      await service.changePassword('u-staff', OWN, 'new-password-1', client);
      const { data } = argOf<UpdateArgs>(prisma.shopStaff.update);
      await expect(argon2.verify(data.passwordHash as string, 'new-password-1')).resolves.toBe(
        true,
      );
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith('u-staff');
      expect(tokens.issue).toHaveBeenCalled();
    });
  });
});
