import { ErrorCode } from '@adsapp/shared';
import * as argon2 from 'argon2';
import type Redis from 'ioredis';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { AdminAuthService } from './admin-auth.service';
import type { OtpService } from './otp/otp.service';
import type { TokenService } from './tokens/token.service';
import { argOf } from '../../testing/mock-args';

const EMAIL = 'admin@adsapp.local';
const PASSWORD = 'correct-horse-battery';
const client = { ip: '1.2.3.4', userAgent: 'jest' };

describe('AdminAuthService (A-01)', () => {
  let passwordHash: string;
  const prisma = {
    user: { findUnique: jest.fn(), update: jest.fn() },
    adminCredential: { update: jest.fn() },
    activityLog: { create: jest.fn() },
    $transaction: jest.fn(),
  };
  const redis = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
  const otp = {
    send: jest.fn().mockResolvedValue({ expiresIn: 300, resendIn: 30 }),
    verify: jest.fn(),
  };
  const tokens = {
    issue: jest.fn().mockResolvedValue({
      accessToken: 'at',
      expiresIn: 900,
      refreshToken: 'rt',
      refreshExpiresAt: new Date(),
      userId: 'a1',
    }),
  };
  const rateLimit = { consumePerIp: jest.fn() };
  let service: AdminAuthService;
  const errorCode = (promise: Promise<unknown>) => promise.catch((e: AppError) => e.code);

  const admin = (credential: Record<string, unknown> = {}, user: Record<string, unknown> = {}) => ({
    id: 'a1',
    role: 'manager',
    status: 'active',
    adminCredential: { passwordHash, failedAttempts: 0, lockedUntil: null, ...credential },
    ...user,
  });

  beforeAll(async () => {
    passwordHash = await argon2.hash(PASSWORD);
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma));
    service = new AdminAuthService(
      prisma as unknown as PrismaService,
      redis as unknown as Redis,
      otp as unknown as OtpService,
      tokens as unknown as TokenService,
      rateLimit as unknown as RateLimitService,
    );
    await service.onModuleInit();
  });

  it('gives the same INVALID_CREDENTIALS for an unknown email and a non-admin account', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(errorCode(service.login(EMAIL, PASSWORD, client))).resolves.toBe(
      ErrorCode.INVALID_CREDENTIALS,
    );
    prisma.user.findUnique.mockResolvedValueOnce(admin({}, { role: 'owner' }));
    await expect(errorCode(service.login(EMAIL, PASSWORD, client))).resolves.toBe(
      ErrorCode.INVALID_CREDENTIALS,
    );
    expect(otp.send).not.toHaveBeenCalled();
  });

  it('refuses an invited admin who has not set a password yet (A-02), like an unknown email', async () => {
    prisma.user.findUnique.mockResolvedValueOnce(
      admin({ passwordHash: null }, { role: 'support' }),
    );
    await expect(errorCode(service.login(EMAIL, PASSWORD, client))).resolves.toBe(
      ErrorCode.INVALID_CREDENTIALS,
    );
    expect(prisma.adminCredential.update).not.toHaveBeenCalled();
    expect(otp.send).not.toHaveBeenCalled();
  });

  it('counts a wrong password and locks the account on the 5th', async () => {
    prisma.user.findUnique.mockResolvedValue(admin({ failedAttempts: 4 }));
    prisma.adminCredential.update.mockResolvedValueOnce({ failedAttempts: 5 });

    await expect(errorCode(service.login(EMAIL, 'wrong-password', client))).resolves.toBe(
      ErrorCode.INVALID_CREDENTIALS,
    );
    expect(prisma.adminCredential.update).toHaveBeenNthCalledWith(1, {
      where: { userId: 'a1' },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    });
    const lock = argOf<{ data: { lockedUntil: Date } }>(prisma.adminCredential.update, 1).data;
    expect(lock.lockedUntil.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
  });

  it('refuses even the right password while locked', async () => {
    prisma.user.findUnique.mockResolvedValue(admin({ lockedUntil: new Date(Date.now() + 60_000) }));
    await expect(errorCode(service.login(EMAIL, PASSWORD, client))).resolves.toBe(
      ErrorCode.ACCOUNT_LOCKED,
    );
    expect(otp.send).not.toHaveBeenCalled();
  });

  it('emails an OTP after the right password and stores a challenge', async () => {
    prisma.user.findUnique.mockResolvedValue(admin({ failedAttempts: 2 }));

    const { challengeId } = await service.login(EMAIL, PASSWORD, client);

    expect(otp.send).toHaveBeenCalledWith({ purpose: 'admin_login', channel: 'email', to: EMAIL });
    expect(redis.set).toHaveBeenCalledWith(
      `admin:challenge:${challengeId}`,
      JSON.stringify({ userId: 'a1', email: EMAIL }),
      'EX',
      300,
    );
    // Failed-attempt counter reset.
    expect(prisma.adminCredential.update).toHaveBeenCalledWith({
      where: { userId: 'a1' },
      data: { failedAttempts: 0, lockedUntil: null },
    });
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('starts a session only after the OTP, logging IP and device', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ userId: 'a1', email: EMAIL }));
    prisma.user.findUnique.mockResolvedValue({ role: 'manager', status: 'active' });
    prisma.user.update.mockResolvedValue({
      id: 'a1',
      role: 'manager',
      name: null,
      phone: null,
      email: EMAIL,
    });

    const outcome = await service.verify('ch1', '123456', client);

    expect(otp.verify).toHaveBeenCalledWith(
      { purpose: 'admin_login', channel: 'email', to: EMAIL },
      '123456',
    );
    expect(prisma.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'admin.login',
        actorId: 'a1',
        ip: '1.2.3.4',
      }) as unknown,
    });
    expect(outcome.result.user.role).toBe('manager');
  });

  it('refuses the OTP step for an account disabled after the password step', async () => {
    redis.get.mockResolvedValue(JSON.stringify({ userId: 'a1', email: EMAIL }));
    prisma.user.findUnique.mockResolvedValue({ role: 'manager', status: 'blocked' });
    await expect(errorCode(service.verify('ch1', '123456', client))).resolves.toBe(
      ErrorCode.ACCOUNT_BLOCKED,
    );
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it('rejects an unknown or expired challenge', async () => {
    redis.get.mockResolvedValue(null);
    await expect(errorCode(service.verify('nope', '123456', client))).resolves.toBe(
      ErrorCode.OTP_EXPIRED,
    );
  });
});
