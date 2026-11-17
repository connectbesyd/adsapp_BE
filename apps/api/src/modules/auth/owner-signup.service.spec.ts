import { ErrorCode } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { GoogleIdentityService } from './google/google-identity.service';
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
  googleSub?: string | null;
  name?: string | null;
};

describe('OwnerSignupService (S-01, rule 2)', () => {
  let byPhone: Row | null;
  let byEmail: Row | null;
  let byGoogle: Row | null;
  const user = {
    findUnique: jest.fn(
      ({ where }: { where: { phone?: string; email?: string; googleSub?: string } }) =>
        Promise.resolve(where.phone ? byPhone : where.googleSub ? byGoogle : byEmail),
    ),
    update: jest.fn(),
    create: jest.fn(),
  };
  const prisma = {
    user,
    $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn({ user })),
  };
  const redis = { get: jest.fn(), set: jest.fn(), del: jest.fn() };
  const otp = { send: jest.fn().mockResolvedValue(300), verify: jest.fn() };
  const tokens = {
    issue: jest.fn().mockResolvedValue({
      accessToken: 'at',
      expiresIn: 900,
      refreshToken: 'rt',
      refreshExpiresAt: new Date(),
      userId: 'u1',
    }),
  };
  const rateLimit = { consumePerIp: jest.fn() };
  const google = { verify: jest.fn() };
  let service: OwnerSignupService;
  const errorCode = (promise: Promise<unknown>) => promise.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    byPhone = null;
    byEmail = null;
    byGoogle = null;
    google.verify.mockResolvedValue({ sub: 'g-123', email: EMAIL, name: 'Asha Shop' });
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
      google as unknown as GoogleIdentityService,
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

    it('returns ALREADY_REGISTERED for an admin phone', async () => {
      byPhone = { id: 'u1', role: 'manager', phone: PHONE };
      await expect(errorCode(service.sendPhoneOtp(PHONE, client))).resolves.toBe(
        ErrorCode.ALREADY_REGISTERED,
      );
    });

    it('sends an SMS OTP for a new phone or an end-user phone', async () => {
      await service.sendPhoneOtp(PHONE, client);
      byPhone = { id: 'u1', role: 'user', phone: PHONE };
      await service.sendPhoneOtp(PHONE, client);
      expect(otp.send).toHaveBeenCalledTimes(2);
      expect(otp.send).toHaveBeenCalledWith({ purpose: 'owner_signup', channel: 'sms', to: PHONE });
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

    it('returns EMAIL_IN_USE when the email belongs to another end user', async () => {
      byEmail = { id: 'u9', role: 'user', phone: '+919999999999' };
      await expect(errorCode(service.sendEmailOtp('t', EMAIL, client))).resolves.toBe(
        ErrorCode.EMAIL_IN_USE,
      );

      // Email user without a phone, but the phone is already a different account.
      byEmail = { id: 'u9', role: 'user', phone: null };
      byPhone = { id: 'u1', role: 'user', phone: PHONE };
      await expect(errorCode(service.sendEmailOtp('t', EMAIL, client))).resolves.toBe(
        ErrorCode.EMAIL_IN_USE,
      );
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

  describe('Google step (instead of email OTP)', () => {
    it('creates the owner with the Google email, id and name; no email OTP', async () => {
      const outcome = await service.verifyGoogle('t', 'id-token', client);

      expect(google.verify).toHaveBeenCalledWith('id-token');
      expect(otp.verify).not.toHaveBeenCalled();
      const { data } = argOf<{ data: Record<string, unknown> }>(user.create);
      expect(data).toMatchObject({
        phone: PHONE,
        email: EMAIL,
        googleSub: 'g-123',
        name: 'Asha Shop',
        role: 'owner',
      });
      expect(data.emailVerifiedAt).toBeInstanceOf(Date);
      expect(outcome.result.isNewUser).toBe(true);
      expect(redis.del).toHaveBeenCalledWith('signup:owner:t');
    });

    it('needs the phone step first', async () => {
      redis.get.mockResolvedValue(null);
      await expect(errorCode(service.verifyGoogle('t', 'id-token', client))).resolves.toBe(
        ErrorCode.SIGNUP_EXPIRED,
      );
      expect(google.verify).not.toHaveBeenCalled();
    });

    it('returns ALREADY_REGISTERED when the Google account belongs to an owner', async () => {
      byGoogle = { id: 'u9', role: 'owner', phone: '+919999999999', googleSub: 'g-123' };
      await expect(errorCode(service.verifyGoogle('t', 'id-token', client))).resolves.toBe(
        ErrorCode.ALREADY_REGISTERED,
      );
      expect(tokens.issue).not.toHaveBeenCalled();
    });

    it('returns EMAIL_IN_USE when the email and the Google id belong to different accounts', async () => {
      byEmail = { id: 'u8', role: 'user', phone: null };
      byGoogle = { id: 'u9', role: 'user', phone: null, googleSub: 'g-123' };
      await expect(errorCode(service.verifyGoogle('t', 'id-token', client))).resolves.toBe(
        ErrorCode.EMAIL_IN_USE,
      );
    });

    it('returns EMAIL_IN_USE when the email is linked to another Google account', async () => {
      byEmail = { id: 'u8', role: 'user', phone: null, googleSub: 'g-other' };
      await expect(errorCode(service.verifyGoogle('t', 'id-token', client))).resolves.toBe(
        ErrorCode.EMAIL_IN_USE,
      );
    });

    it('upgrades the end user who signed in with this Google account and adds the phone', async () => {
      byGoogle = {
        id: 'u7',
        role: 'user',
        phone: null,
        googleSub: 'g-123',
        status: 'active',
        name: 'Asha',
      };
      await service.verifyGoogle('t', 'id-token', client);

      expect(user.create).not.toHaveBeenCalled();
      expect(argOf(user.update)).toMatchObject({
        where: { id: 'u7' },
        data: { role: 'owner', phone: PHONE, googleSub: 'g-123', name: 'Asha' },
      });
    });
  });
});
