import { ErrorCode } from '@adsapp/shared';
import * as argon2 from 'argon2';
import type Redis from 'ioredis';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { AdminAuthService } from './admin-auth.service';
import { ADMIN_LOCKOUT } from './auth.constants';
import type { OtpService } from './otp/otp.service';
import type { TokenService } from './tokens/token.service';
import type { TurnstileService } from './turnstile.service';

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
  /** Counts per rate-limit key, like RateLimitService in Valkey. */
  let counts: Record<string, number>;
  const rateLimit = {
    consumePerIp: jest.fn(),
    hit: jest.fn((key: string, limit: number, windowSeconds: number) => {
      counts[key] = (counts[key] ?? 0) + 1;
      return Promise.resolve({
        allowed: counts[key] <= limit,
        count: counts[key],
        retryAfter: windowSeconds,
      });
    }),
    peek: jest.fn((key: string) =>
      Promise.resolve({ count: counts[key] ?? 0, retryAfter: counts[key] ? 900 : 0 }),
    ),
    reset: jest.fn((key: string) => {
      delete counts[key];
      return Promise.resolve();
    }),
  };
  const turnstile = { enabled: true, siteKey: 'site-key', verify: jest.fn() };
  const PER_IP_KEY = `admin-fail:ip:${EMAIL}:1.2.3.4`;
  const ACCOUNT_KEY = `admin-fail:${EMAIL}`;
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
    counts = {};
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma));
    service = new AdminAuthService(
      prisma as unknown as PrismaService,
      redis as unknown as Redis,
      otp as unknown as OtpService,
      tokens as unknown as TokenService,
      rateLimit as unknown as RateLimitService,
      turnstile as unknown as TurnstileService,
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

  it('counts wrong passwords per email and IP: the 5th locks that IP out of the email', async () => {
    prisma.user.findUnique.mockResolvedValue(admin());
    for (let i = 0; i < 5; i++) {
      await expect(errorCode(service.login(EMAIL, 'wrong-password', client))).resolves.toBe(
        ErrorCode.INVALID_CREDENTIALS,
      );
    }
    expect(counts[PER_IP_KEY]).toBe(5);
    expect(counts[ACCOUNT_KEY]).toBe(5);

    // Even the right password is refused from this IP while locked …
    await expect(errorCode(service.login(EMAIL, PASSWORD, client))).resolves.toBe(
      ErrorCode.ACCOUNT_LOCKED,
    );
    expect(otp.send).not.toHaveBeenCalled();
    // … but the admin can still log in from their own IP (audit S2).
    await expect(
      service.login(EMAIL, PASSWORD, { ...client, ip: '5.6.7.8' }),
    ).resolves.toHaveProperty('challengeId');
    // The database lock is no longer used.
    expect(prisma.adminCredential.update).not.toHaveBeenCalled();
  });

  describe('many wrong passwords from all IPs: the Turnstile check, never a lock', () => {
    const elsewhere = { ...client, ip: '9.9.9.9' };
    const errorOf = (promise: Promise<unknown>) => promise.catch((e: AppError) => e);

    beforeEach(() => {
      prisma.user.findUnique.mockResolvedValue(admin());
      counts[ACCOUNT_KEY] = ADMIN_LOCKOUT.CAPTCHA_AFTER_FAILED;
    });

    it('asks for the check (with the site key) instead of locking the email', async () => {
      const error = await errorOf(service.login(EMAIL, PASSWORD, elsewhere));
      expect(error).toHaveProperty('code', ErrorCode.CAPTCHA_REQUIRED);
      expect(error).toHaveProperty('details', { siteKey: 'site-key' });
      expect(turnstile.verify).not.toHaveBeenCalled();
      expect(otp.send).not.toHaveBeenCalled();
    });

    it('lets the real admin in after passing the check', async () => {
      turnstile.verify.mockResolvedValueOnce(true);
      await expect(service.login(EMAIL, PASSWORD, elsewhere, 'token')).resolves.toHaveProperty(
        'challengeId',
      );
      expect(turnstile.verify).toHaveBeenCalledWith('token', '9.9.9.9');
    });

    it('refuses a token Cloudflare rejects, before checking the password', async () => {
      turnstile.verify.mockResolvedValueOnce(false);
      await expect(
        errorCode(service.login(EMAIL, 'wrong-password', elsewhere, 'bad')),
      ).resolves.toBe(ErrorCode.CAPTCHA_REQUIRED);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(counts[ACCOUNT_KEY]).toBe(ADMIN_LOCKOUT.CAPTCHA_AFTER_FAILED);
    });

    it('asks unknown emails for the check at the same count', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      counts[`admin-fail:nobody@adsapp.local`] = ADMIN_LOCKOUT.CAPTCHA_AFTER_FAILED;
      await expect(
        errorCode(service.login('nobody@adsapp.local', PASSWORD, elsewhere)),
      ).resolves.toBe(ErrorCode.CAPTCHA_REQUIRED);
    });

    it('needs no check below the count', async () => {
      counts[ACCOUNT_KEY] = ADMIN_LOCKOUT.CAPTCHA_AFTER_FAILED - 1;
      await expect(service.login(EMAIL, PASSWORD, elsewhere)).resolves.toHaveProperty(
        'challengeId',
      );
    });

    it('is skipped when Turnstile is not set up (development only)', async () => {
      turnstile.enabled = false;
      await expect(service.login(EMAIL, PASSWORD, elsewhere)).resolves.toHaveProperty(
        'challengeId',
      );
      turnstile.enabled = true;
    });
  });

  it('counts and locks an unknown email exactly like an admin email', async () => {
    prisma.user.findUnique.mockResolvedValue(null);
    for (let i = 0; i < 5; i++) {
      await expect(errorCode(service.login(EMAIL, 'wrong-password', client))).resolves.toBe(
        ErrorCode.INVALID_CREDENTIALS,
      );
    }
    await expect(errorCode(service.login(EMAIL, PASSWORD, client))).resolves.toBe(
      ErrorCode.ACCOUNT_LOCKED,
    );
  });

  it('clears the email + IP count after the right password, but not the email-wide count', async () => {
    prisma.user.findUnique.mockResolvedValue(admin());
    counts[PER_IP_KEY] = 3;
    counts[ACCOUNT_KEY] = 5;
    await service.login(EMAIL, PASSWORD, client);
    expect(counts[PER_IP_KEY]).toBeUndefined();
    expect(counts[ACCOUNT_KEY]).toBe(5);
  });

  it('emails an OTP after the right password and stores a challenge', async () => {
    prisma.user.findUnique.mockResolvedValue(admin());

    const { challengeId } = await service.login(EMAIL, PASSWORD, client);

    expect(otp.send).toHaveBeenCalledWith({ purpose: 'admin_login', channel: 'email', to: EMAIL });
    expect(redis.set).toHaveBeenCalledWith(
      `admin:challenge:${challengeId}`,
      JSON.stringify({ userId: 'a1', email: EMAIL }),
      'EX',
      300,
    );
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
