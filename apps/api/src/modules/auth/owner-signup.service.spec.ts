import { ErrorCode } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { OtpSendGate } from './otp/otp-send-gate.service';
import type { OtpService } from './otp/otp.service';
import { OwnerSignupService } from './owner-signup.service';
import type { TokenService } from './tokens/token.service';
import { argOf } from '../../testing/mock-args';

const PHONE = '+919000000001';
const EMAIL = 'owner@example.com';
const client = { ip: '1.2.3.4', userAgent: 'jest' };

type Row = {
  id: string;
  role: string;
  phone: string | null;
  status?: string;
  consentAt?: Date | null;
  name?: string | null;
};

describe('OwnerSignupService (S-01, rule 2)', () => {
  let byPhone: Row | null;
  let byEmail: Row | null;
  const user = {
    findUnique: jest.fn(({ where }: { where: { phone?: string; email?: string } }) =>
      Promise.resolve(where.phone ? byPhone : byEmail),
    ),
    update: jest.fn(),
    create: jest.fn(),
  };
  const prisma = {
    user,
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn({ user })),
  };
  const redis = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
  const sent = { expiresIn: 300, resendIn: 30 };
  const otp = {
    send: jest.fn().mockResolvedValue(sent),
    sendDecoy: jest.fn().mockResolvedValue(sent),
    verify: jest.fn(),
    assertCanSend: jest.fn(),
  };
  const tokens = {
    issue: jest.fn().mockResolvedValue({
      accessToken: 'at',
      expiresIn: 900,
      refreshToken: 'rt',
      refreshExpiresAt: new Date(),
      userId: 'u1',
    }),
  };
  /** Runs the attempt like limitFailuresPerIp; counts calls only. */
  const rateLimit = {
    consumePerIp: jest.fn(),
    limitFailuresPerIp: jest.fn(
      (_action: string, _ip: string | null, _rule: unknown, attempt: () => Promise<unknown>) =>
        attempt(),
    ),
  };
  const sendGate = { pass: jest.fn() };
  let service: OwnerSignupService;
  const errorCode = (promise: Promise<unknown>) => promise.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    byPhone = null;
    byEmail = null;
    redis.get.mockResolvedValue(JSON.stringify({ phone: PHONE }));
    user.update.mockResolvedValue({
      id: 'u1',
      role: 'owner',
      name: null,
      phone: PHONE,
      email: EMAIL,
    });
    user.create.mockResolvedValue({
      id: 'u2',
      role: 'owner',
      name: null,
      phone: PHONE,
      email: EMAIL,
    });
    service = new OwnerSignupService(
      prisma as unknown as PrismaService,
      redis as unknown as Redis,
      otp as unknown as OtpService,
      tokens as unknown as TokenService,
      rateLimit as unknown as RateLimitService,
      sendGate as unknown as OtpSendGate,
    );
  });

  describe('phone step', () => {
    it('returns ALREADY_REGISTERED for an owner phone without sending an OTP', async () => {
      byPhone = { id: 'u1', role: 'owner', phone: PHONE };
      await expect(errorCode(service.sendPhoneOtp(PHONE, client))).resolves.toBe(
        ErrorCode.ALREADY_REGISTERED,
      );
      expect(otp.send).not.toHaveBeenCalled();
    });

    it("answers an admin's phone like a new one, but sends no code (hides admin accounts)", async () => {
      const normal = await service.sendPhoneOtp(PHONE, client);
      byPhone = { id: 'a1', role: 'manager', phone: PHONE };
      await expect(service.sendPhoneOtp(PHONE, client)).resolves.toEqual(normal);
      expect(otp.send).toHaveBeenCalledTimes(1);
      expect(otp.sendDecoy).toHaveBeenCalledWith({
        purpose: 'owner_signup',
        channel: 'whatsapp',
        to: PHONE,
      });
    });

    it('sends a WhatsApp OTP for a new phone or an end-user phone', async () => {
      await service.sendPhoneOtp(PHONE, client);
      byPhone = { id: 'u1', role: 'user', phone: PHONE };
      await service.sendPhoneOtp(PHONE, client);
      expect(otp.send).toHaveBeenCalledTimes(2);
      expect(otp.send).toHaveBeenCalledWith({
        purpose: 'owner_signup',
        channel: 'whatsapp',
        to: PHONE,
      });
    });

    it("checks the phone's own limits first, then the IP's with the captcha token", async () => {
      await service.sendPhoneOtp(PHONE, client, 'tok');
      expect(otp.assertCanSend).toHaveBeenCalledWith({
        purpose: 'owner_signup',
        channel: 'whatsapp',
        to: PHONE,
      });
      expect(sendGate.pass).toHaveBeenCalledWith(client, 'tok');
      otp.assertCanSend.mockRejectedValueOnce(new Error('wait'));
      await expect(service.sendPhoneOtp(PHONE, client)).rejects.toThrow('wait');
      expect(sendGate.pass).toHaveBeenCalledTimes(1);
    });

    it('stores the verified phone behind a sign-up token', async () => {
      const token = await service.verifyPhone(PHONE, '123456', client);
      expect(redis.set).toHaveBeenCalledWith(
        `signup:owner:${token}`,
        JSON.stringify({ phone: PHONE }),
        'EX',
        1800,
      );
    });
  });

  describe('email step', () => {
    it('needs a valid sign-up token', async () => {
      redis.get.mockResolvedValue(null);
      await expect(errorCode(service.sendEmailOtp('bad', EMAIL, client))).resolves.toBe(
        ErrorCode.SIGNUP_EXPIRED,
      );
      expect(otp.send).not.toHaveBeenCalled();
    });

    it('returns ALREADY_REGISTERED for an owner email without sending an OTP', async () => {
      byEmail = { id: 'u9', role: 'owner', phone: '+919999999999' };
      await expect(errorCode(service.sendEmailOtp('t', EMAIL, client))).resolves.toBe(
        ErrorCode.ALREADY_REGISTERED,
      );
      expect(otp.send).not.toHaveBeenCalled();
    });

    it.each(['support', 'manager', 'admin', 'super_admin'])(
      "answers a %s's email like a new one, but sends no code",
      async (role) => {
        byEmail = { id: 'a1', role, phone: null };
        await expect(service.sendEmailOtp('t', EMAIL, client)).resolves.toEqual(sent);
        expect(otp.send).not.toHaveBeenCalled();
        expect(otp.sendDecoy).toHaveBeenCalledWith({
          purpose: 'owner_signup',
          channel: 'email',
          to: EMAIL,
        });
      },
    );

    it('never turns an admin account into an owner', async () => {
      byEmail = { id: 'a1', role: 'admin', phone: null };
      await expect(errorCode(service.verifyEmail('t', EMAIL, '123456', client))).resolves.toBe(
        ErrorCode.ALREADY_REGISTERED,
      );
      expect(user.update).not.toHaveBeenCalled();
      expect(user.create).not.toHaveBeenCalled();
    });

    it("another end user's email gets a normal code: no EMAIL_IN_USE before it (SEC-10)", async () => {
      byEmail = { id: 'u9', role: 'user', phone: '+919999999999' };
      await expect(service.sendEmailOtp('t', EMAIL, client)).resolves.toEqual(sent);

      // Email user without a phone, but the phone is already a different account.
      byEmail = { id: 'u9', role: 'user', phone: null };
      byPhone = { id: 'u1', role: 'user', phone: PHONE };
      await expect(service.sendEmailOtp('t', EMAIL, client)).resolves.toEqual(sent);
      expect(otp.send).toHaveBeenCalledTimes(2);
    });

    it('says EMAIL_IN_USE only after the email code is verified, and changes nothing', async () => {
      byEmail = { id: 'u9', role: 'user', phone: '+919999999999' };
      await expect(errorCode(service.verifyEmail('t', EMAIL, '123456', client))).resolves.toBe(
        ErrorCode.EMAIL_IN_USE,
      );
      expect(otp.verify).toHaveBeenCalled();
      expect(user.update).not.toHaveBeenCalled();
      expect(user.create).not.toHaveBeenCalled();
      expect(tokens.issue).not.toHaveBeenCalled();
    });

    it('accepts the email of the same end-user account as the phone', async () => {
      byPhone = { id: 'u1', role: 'user', phone: PHONE };
      byEmail = { id: 'u1', role: 'user', phone: PHONE };
      await service.sendEmailOtp('t', EMAIL, client);
      expect(otp.send).toHaveBeenCalledWith({
        purpose: 'owner_signup',
        channel: 'email',
        to: EMAIL,
      });
    });
  });

  describe('completion', () => {
    it('creates a new owner with both contacts verified and consent recorded', async () => {
      const outcome = await service.verifyEmail('t', EMAIL, '123456', client);

      const { data } = argOf<{ data: Record<string, unknown> }>(user.create);
      expect(data).toMatchObject({ phone: PHONE, email: EMAIL, role: 'owner' });
      expect(data.phoneVerifiedAt).toBeInstanceOf(Date);
      expect(data.emailVerifiedAt).toBeInstanceOf(Date);
      expect(data.consentAt).toBeInstanceOf(Date);
      expect(outcome.result.isNewUser).toBe(true);
      expect(redis.del).toHaveBeenCalledWith('signup:owner:t');
    });

    it('upgrades an existing end-user account to owner', async () => {
      byPhone = { id: 'u1', role: 'user', phone: PHONE, status: 'active', consentAt: null };
      const outcome = await service.verifyEmail('t', EMAIL, '123456', client);

      expect(user.create).not.toHaveBeenCalled();
      expect(argOf(user.update)).toMatchObject({
        where: { id: 'u1' },
        data: { role: 'owner', email: EMAIL },
      });
      expect(outcome.result.isNewUser).toBe(false);
    });

    it('re-checks registration after the OTP (another sign-up won the race)', async () => {
      byPhone = { id: 'u1', role: 'owner', phone: PHONE };
      await expect(errorCode(service.verifyEmail('t', EMAIL, '123456', client))).resolves.toBe(
        ErrorCode.ALREADY_REGISTERED,
      );
      expect(tokens.issue).not.toHaveBeenCalled();
    });
  });
});
