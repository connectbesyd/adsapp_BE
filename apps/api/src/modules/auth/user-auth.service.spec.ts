import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import type { GoogleIdentityService } from './google/google-identity.service';
import type { OtpSendGate } from './otp/otp-send-gate.service';
import type { OtpService } from './otp/otp.service';
import type { TokenService } from './tokens/token.service';
import { UserAuthService } from './user-auth.service';

const client = { ip: '1.2.3.4', userAgent: 'jest' };
const GOOGLE = { sub: 'g-123', email: 'asha@gmail.com', name: 'Asha' };

type Row = Record<string, unknown> & { id: string };

describe('UserAuthService (U-11)', () => {
  let bySub: Row | null;
  let byEmail: Row | null;
  let byPhone: Row | null;
  const user = {
    findUnique: jest.fn(
      ({ where }: { where: { googleSub?: string; email?: string; phone?: string } }) =>
        Promise.resolve(where.googleSub ? bySub : where.phone ? byPhone : byEmail),
    ),
    update: jest.fn(),
    create: jest.fn(),
  };
  const otp = {
    send: jest.fn(),
    sendDecoy: jest.fn(),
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
  const google = { verify: jest.fn() };
  let service: UserAuthService;
  const errorCode = (promise: Promise<unknown>) => promise.catch((e: AppError) => e.code);
  const account = (row: Partial<Row> = {}): Row => ({
    id: 'u1',
    role: 'user',
    status: 'active',
    name: null,
    phone: null,
    email: GOOGLE.email,
    googleSub: null,
    emailVerifiedAt: null,
    phoneVerifiedAt: null,
    ...row,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    bySub = null;
    byEmail = null;
    byPhone = null;
    google.verify.mockResolvedValue(GOOGLE);
    user.create.mockImplementation(({ data }: { data: Row }) =>
      Promise.resolve({ ...account(), ...data }),
    );
    user.update.mockResolvedValue(account());
    service = new UserAuthService(
      { user } as unknown as PrismaService,
      otp as unknown as OtpService,
      tokens as unknown as TokenService,
      rateLimit as unknown as RateLimitService,
      google as unknown as GoogleIdentityService,
      sendGate as unknown as OtpSendGate,
    );
  });

  describe('OTP login', () => {
    it('creates the account at the first login with the contact verified and consent recorded', async () => {
      const outcome = await service.verifyOtp(
        { channel: 'whatsapp', phone: '+919000000001' },
        '123456',
        client,
      );
      expect(otp.verify).toHaveBeenCalledWith(
        { purpose: 'login', channel: 'whatsapp', to: '+919000000001' },
        '123456',
      );
      const { data } = argOf<{ data: Row }>(user.create);
      expect(data.phoneVerifiedAt).toBeInstanceOf(Date);
      expect(data.consentAt).toBeInstanceOf(Date);
      expect(outcome.result.isNewUser).toBe(true);
    });

    it('refuses admins and blocked accounts', async () => {
      byPhone = account({ role: 'support' });
      await expect(
        errorCode(service.verifyOtp({ channel: 'whatsapp', phone: '+919000000001' }, '1', client)),
      ).resolves.toBe(ErrorCode.ADMIN_LOGIN_REQUIRED);
      byPhone = account({ status: 'blocked' });
      await expect(
        errorCode(service.verifyOtp({ channel: 'whatsapp', phone: '+919000000001' }, '1', client)),
      ).resolves.toBe(ErrorCode.ACCOUNT_BLOCKED);
      expect(tokens.issue).not.toHaveBeenCalled();
    });

    it('answers an admin\'s phone or email with "code sent" but sends no code (S1)', async () => {
      byEmail = account({ role: 'manager', email: 'boss@adsapp.in' });
      await service.sendOtp({ channel: 'email', email: 'boss@adsapp.in' }, client);
      expect(otp.sendDecoy).toHaveBeenCalledWith({
        purpose: 'login',
        channel: 'email',
        to: 'boss@adsapp.in',
      });
      byPhone = account({ role: 'super_admin', phone: '+919000000003' });
      await service.sendOtp({ channel: 'whatsapp', phone: '+919000000003' }, client);
      expect(otp.sendDecoy).toHaveBeenCalledTimes(2);
      expect(otp.send).not.toHaveBeenCalled();
    });

    it('sends a real code to everyone else, known or new', async () => {
      byPhone = account({ role: 'owner', phone: '+919000000004' });
      await service.sendOtp({ channel: 'whatsapp', phone: '+919000000004' }, client);
      byEmail = null;
      await service.sendOtp({ channel: 'email', email: 'new@gmail.com' }, client);
      expect(otp.send).toHaveBeenCalledTimes(2);
      expect(otp.sendDecoy).not.toHaveBeenCalled();
    });

    it("checks the contact's own limits before the IP's, so a tap during the wait isn't counted", async () => {
      const order: string[] = [];
      otp.assertCanSend.mockImplementationOnce(() => order.push('contact'));
      sendGate.pass.mockImplementationOnce(() => order.push('ip'));
      await service.sendOtp({ channel: 'whatsapp', phone: '+919000000005' }, client, 'tok');
      expect(order).toEqual(['contact', 'ip']);
      expect(otp.assertCanSend).toHaveBeenCalledWith({
        purpose: 'login',
        channel: 'whatsapp',
        to: '+919000000005',
      });
      expect(sendGate.pass).toHaveBeenCalledWith(client, 'tok');

      otp.assertCanSend.mockRejectedValueOnce(new Error('wait 30 seconds'));
      await expect(
        service.sendOtp({ channel: 'whatsapp', phone: '+919000000005' }, client),
      ).rejects.toThrow('wait 30 seconds');
      expect(sendGate.pass).toHaveBeenCalledTimes(1); // the refused tap never reached the IP limit
    });

    it('counts only wrong codes against the IP', async () => {
      await service.verifyOtp({ channel: 'whatsapp', phone: '+919000000001' }, '123456', client);
      expect(rateLimit.limitFailuresPerIp).toHaveBeenCalledWith(
        'otp-verify',
        client.ip,
        expect.objectContaining({ limit: 60, perNetwork: true }),
        expect.any(Function),
      );
      expect(rateLimit.consumePerIp).not.toHaveBeenCalled();
    });

    it('records consent at the first login of an account created by a shop owner (staff)', async () => {
      byPhone = account({ role: 'staff', phone: '+919000000002', consentAt: null });
      await service.verifyOtp({ channel: 'whatsapp', phone: '+919000000002' }, '123456', client);
      const { data } = argOf<{ data: Row }>(user.update);
      expect(data.consentAt).toBeInstanceOf(Date);
      expect(data.phoneVerifiedAt).toBeInstanceOf(Date);
    });
  });

  describe('Continue with Google', () => {
    it('creates a new account with the Google email, id and name', async () => {
      const outcome = await service.loginWithGoogle('id-token', client);

      const { data } = argOf<{ data: Row }>(user.create);
      expect(data).toMatchObject({ email: GOOGLE.email, googleSub: 'g-123', name: 'Asha' });
      expect(data.emailVerifiedAt).toBeInstanceOf(Date);
      expect(data.consentAt).toBeInstanceOf(Date);
      expect(outcome.result.isNewUser).toBe(true);
    });

    it('logs in the account already linked to this Google id', async () => {
      bySub = account({ googleSub: 'g-123', email: 'old@gmail.com' });
      const outcome = await service.loginWithGoogle('id-token', client);

      expect(user.create).not.toHaveBeenCalled();
      expect(argOf(user.update)).toMatchObject({ where: { id: 'u1' } });
      expect(outcome.result.isNewUser).toBe(false);
    });

    it('links an existing end-user email account to Google', async () => {
      byEmail = account({ id: 'u5', name: 'Kept name' });
      await service.loginWithGoogle('id-token', client);

      const { where, data } = argOf<{ where: Row; data: Row }>(user.update);
      expect(where).toEqual({ id: 'u5' });
      expect(data.googleSub).toBe('g-123');
      expect(data.emailVerifiedAt).toBeInstanceOf(Date);
      expect(data).not.toHaveProperty('name');
    });

    it('refuses an email already linked to a different Google account', async () => {
      byEmail = account({ googleSub: 'g-other' });
      await expect(errorCode(service.loginWithGoogle('id-token', client))).resolves.toBe(
        ErrorCode.EMAIL_IN_USE,
      );
    });

    it('refuses shop owner and staff accounts: they log in by OTP', async () => {
      for (const role of ['owner', 'staff']) {
        byEmail = account({ role });
        await expect(errorCode(service.loginWithGoogle('id-token', client))).resolves.toBe(
          ErrorCode.OTP_LOGIN_REQUIRED,
        );
        bySub = account({ role, googleSub: 'g-123' });
        await expect(errorCode(service.loginWithGoogle('id-token', client))).resolves.toBe(
          ErrorCode.OTP_LOGIN_REQUIRED,
        );
        bySub = null;
      }
      expect(user.update).not.toHaveBeenCalled();
      expect(tokens.issue).not.toHaveBeenCalled();
    });

    it('refuses admin accounts', async () => {
      byEmail = account({ role: 'super_admin' });
      await expect(errorCode(service.loginWithGoogle('id-token', client))).resolves.toBe(
        ErrorCode.ADMIN_LOGIN_REQUIRED,
      );
    });

    it('does not touch the database when Google rejects the token', async () => {
      google.verify.mockRejectedValue(new Error('GOOGLE_TOKEN_INVALID'));
      await expect(service.loginWithGoogle('bad', client)).rejects.toThrow('GOOGLE_TOKEN_INVALID');
      expect(user.findUnique).not.toHaveBeenCalled();
    });
  });
});
