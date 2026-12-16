import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError } from '../../../common/errors/app-error';
import type { RateLimitService } from '../../../common/rate-limit/rate-limit.service';
import type { Env } from '../../../config/env.schema';
import type { AlertService } from '../../../infra/alerts/alerts.module';
import { OTP } from '../auth.constants';
import type { OtpSender } from './otp-sender.service';
import { OtpService, type OtpTarget, waitText } from './otp.service';
import { argOf } from '../../../testing/mock-args';

const target: OtpTarget = { purpose: 'login', channel: 'whatsapp', to: '+919000000001' };
const FAIL_KEY = 'otp:fail:whatsapp:+919000000001';
const RESEND_KEY = 'otp:resend:whatsapp:+919000000001';

describe('OtpService', () => {
  const multi = { del: jest.fn(), hset: jest.fn(), expire: jest.fn(), exec: jest.fn() };
  const redis = {
    multi: jest.fn(() => multi),
    eval: jest.fn(),
    del: jest.fn(),
    get: jest.fn(),
    ttl: jest.fn(),
    set: jest.fn(),
    expire: jest.fn(),
    incr: jest.fn(),
  };
  const alerts = { send: jest.fn() };
  /** Counts per rate-limit key, as RateLimitService.hit would. */
  let counts: Record<string, number>;
  const rateLimit = {
    hit: jest.fn((key: string, limit: number, windowSeconds: number) => {
      counts[key] = (counts[key] ?? 0) + 1;
      return Promise.resolve({
        allowed: counts[key] <= limit,
        count: counts[key],
        retryAfter: windowSeconds,
      });
    }),
    peek: jest.fn((key: string) => Promise.resolve({ count: counts[key] ?? 0, retryAfter: 120 })),
  };
  const sender = { assertAvailable: jest.fn(), deliver: jest.fn() };
  const settings: Record<string, unknown> = {
    OTP_SECRET: 'test-otp-secret-123',
    OTP_TEST_PHONES: ['+919000000009'],
    OTP_TEST_CODE: '424242',
    WHATSAPP_CODE_DAILY_LIMIT: 10,
  };
  const config = { get: (key: string) => settings[key] } as unknown as ConfigService<Env, true>;
  let service: OtpService;
  const failure = (promise: Promise<unknown>) =>
    promise.then<AppError | null, AppError>(
      () => null,
      (e: AppError) => e,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    counts = {};
    multi.del.mockReturnValue(multi);
    multi.hset.mockReturnValue(multi);
    multi.expire.mockReturnValue(multi);
    redis.get.mockResolvedValue(null);
    redis.ttl.mockResolvedValue(-2); // no key
    redis.set.mockResolvedValue('OK');
    redis.incr.mockResolvedValue(2);
    service = new OtpService(
      redis as unknown as Redis,
      rateLimit as unknown as RateLimitService,
      sender as unknown as OtpSender,
      alerts as unknown as AlertService,
      config,
    );
  });

  describe('send', () => {
    it('stores only a hash of a 6-digit code with a 5-minute TTL and delivers the code', async () => {
      await expect(service.send(target)).resolves.toEqual({ expiresIn: 300, resendIn: 30 });

      const code = argOf<string>(sender.deliver, 0, 1);
      expect(code).toMatch(/^\d{6}$/);
      const stored = argOf<{ hash: string; attempts: number }>(multi.hset, 0, 1);
      expect(stored.attempts).toBe(0);
      expect(stored.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.hash).not.toContain(code);
      expect(multi.expire).toHaveBeenCalledWith(
        'otp:login:whatsapp:+919000000001',
        OTP.TTL_SECONDS,
      );
    });

    it('allows 3 sends per 10 minutes and 10 per day for each phone/email', async () => {
      await service.send(target);
      expect(rateLimit.hit).toHaveBeenCalledWith('otp:send:whatsapp:+919000000001', 3, 600);
      expect(rateLimit.hit).toHaveBeenCalledWith('otp:send:day:whatsapp:+919000000001', 10, 86400);
    });

    it('makes the user wait before each resend: 30 s, 1, 2, then 5 minutes', async () => {
      const waits: number[] = [];
      for (let i = 0; i < 5; i++) {
        counts['otp:send:whatsapp:+919000000001'] = 0; // only the daily count matters here
        await service.send(target);
        waits.push(argOf<number>(redis.expire, i, 1));
      }
      expect(waits).toEqual([30, 60, 120, 300, 300]);
      expect(redis.set).toHaveBeenCalledWith(RESEND_KEY, '1', 'EX', 30, 'NX');
    });

    it('refuses a resend during the wait, without counting or sending', async () => {
      redis.set.mockResolvedValueOnce(null);
      redis.ttl.mockResolvedValueOnce(17);
      const error = await failure(service.send(target));
      expect(error?.code).toBe(ErrorCode.RATE_LIMITED);
      expect(error?.details).toEqual({ retryAfter: 17 });
      expect(rateLimit.hit).not.toHaveBeenCalled();
      expect(sender.deliver).not.toHaveBeenCalled();
    });

    it('reports the longer wait when the 10-minute limit is used up', async () => {
      counts['otp:send:whatsapp:+919000000001'] = 2;
      await expect(service.send(target)).resolves.toEqual({ expiresIn: 300, resendIn: 600 });
    });

    it('does not store or deliver a code over the 10-minute limit', async () => {
      counts['otp:send:whatsapp:+919000000001'] = 3;
      await expect(failure(service.send(target))).resolves.toHaveProperty(
        'code',
        ErrorCode.RATE_LIMITED,
      );
      expect(multi.hset).not.toHaveBeenCalled();
      expect(sender.deliver).not.toHaveBeenCalled();
    });

    it('alerts the team once at 80% of the daily WhatsApp code ceiling', async () => {
      redis.incr.mockResolvedValue(8);
      await service.send(target);
      expect(alerts.send).toHaveBeenCalledTimes(1);
      expect(sender.deliver).toHaveBeenCalled();
    });

    it('stops WhatsApp codes past the daily ceiling, alerts once, and keeps email working', async () => {
      redis.incr.mockResolvedValue(11);
      const error = await failure(service.send(target));
      expect(error?.code).toBe(ErrorCode.WHATSAPP_UNAVAILABLE);
      expect(alerts.send).toHaveBeenCalledTimes(1);
      expect(sender.deliver).not.toHaveBeenCalled();
      expect(multi.hset).not.toHaveBeenCalled();
      expect(redis.del).toHaveBeenCalledWith(RESEND_KEY);

      redis.incr.mockResolvedValue(12);
      alerts.send.mockClear();
      await failure(service.send(target));
      expect(alerts.send).not.toHaveBeenCalled();

      redis.incr.mockClear();
      await service.send({ purpose: 'login', channel: 'email', to: 'a@b.in' });
      expect(redis.incr).not.toHaveBeenCalled();
      expect(sender.deliver).toHaveBeenCalled();
    });

    it('stops at 10 codes a day', async () => {
      counts['otp:send:day:whatsapp:+919000000001'] = 10;
      const error = await failure(service.send(target));
      expect(error?.code).toBe(ErrorCode.RATE_LIMITED);
      expect(error?.details).toEqual({ retryAfter: 86400 });
      expect(sender.deliver).not.toHaveBeenCalled();
    });

    it('sends nothing while the phone/email is locked for wrong codes', async () => {
      redis.get.mockResolvedValueOnce(String(OTP.MAX_FAILED_PER_CONTACT));
      redis.ttl.mockResolvedValueOnce(3600);
      const error = await failure(service.send(target));
      expect(redis.get).toHaveBeenCalledWith(FAIL_KEY);
      expect(error?.code).toBe(ErrorCode.OTP_LOCKED);
      expect(error?.details).toEqual({ retryAfter: 3600 });
      expect(error?.message).toBe('Too many wrong codes. Try again in 1 hour.');
      expect(redis.set).not.toHaveBeenCalled();
      expect(rateLimit.hit).not.toHaveBeenCalled();
      expect(sender.deliver).not.toHaveBeenCalled();
    });

    it('checks the channel is available before counting a send', async () => {
      sender.assertAvailable.mockImplementationOnce(() => {
        throw new Error('WHATSAPP_UNAVAILABLE');
      });
      await expect(service.send(target)).rejects.toThrow('WHATSAPP_UNAVAILABLE');
      expect(rateLimit.hit).not.toHaveBeenCalled();
    });

    it('discards the stored code and the resend wait when delivery fails', async () => {
      sender.deliver.mockRejectedValueOnce(new Error('smtp down'));
      await expect(service.send(target)).rejects.toThrow('smtp down');
      expect(redis.del).toHaveBeenCalledWith('otp:login:whatsapp:+919000000001', RESEND_KEY);
    });
  });

  describe('assertCanSend (read-only, runs before the per-IP limit)', () => {
    it('passes a contact within its limits, writing nothing', async () => {
      await expect(service.assertCanSend(target)).resolves.toBeUndefined();
      expect(rateLimit.hit).not.toHaveBeenCalled();
      expect(redis.set).not.toHaveBeenCalled();
      expect(redis.incr).not.toHaveBeenCalled();
    });

    it('refuses during the resend wait with the seconds left', async () => {
      redis.ttl.mockResolvedValueOnce(17);
      const error = await failure(service.assertCanSend(target));
      expect(error?.code).toBe(ErrorCode.RATE_LIMITED);
      expect(error?.details).toEqual({ retryAfter: 17 });
      expect(redis.ttl).toHaveBeenCalledWith(RESEND_KEY);
    });

    it('refuses at 3 codes in 10 minutes and at 10 a day', async () => {
      counts['otp:send:whatsapp:+919000000001'] = 3;
      await expect(failure(service.assertCanSend(target))).resolves.toHaveProperty(
        'code',
        ErrorCode.RATE_LIMITED,
      );
      counts['otp:send:whatsapp:+919000000001'] = 0;
      counts['otp:send:day:whatsapp:+919000000001'] = 10;
      await expect(failure(service.assertCanSend(target))).resolves.toHaveProperty(
        'code',
        ErrorCode.RATE_LIMITED,
      );
      expect(rateLimit.hit).not.toHaveBeenCalled();
    });

    it('refuses a locked contact', async () => {
      redis.get.mockImplementation((key: string) =>
        Promise.resolve(key === FAIL_KEY ? String(OTP.MAX_FAILED_PER_CONTACT) : null),
      );
      redis.ttl.mockResolvedValueOnce(900);
      await expect(failure(service.assertCanSend(target))).resolves.toHaveProperty(
        'code',
        ErrorCode.OTP_LOCKED,
      );
    });

    it('lets test phones through without reading anything', async () => {
      await service.assertCanSend({ ...target, to: '+919000000009' });
      expect(redis.ttl).not.toHaveBeenCalled();
      expect(rateLimit.peek).not.toHaveBeenCalled();
    });
  });

  describe('sendDecoy (hides admin accounts)', () => {
    it('answers, counts and stores a code like send, but delivers nothing', async () => {
      await expect(service.sendDecoy(target)).resolves.toEqual({ expiresIn: 300, resendIn: 30 });
      expect(rateLimit.hit).toHaveBeenCalledTimes(2);
      expect(multi.hset).toHaveBeenCalled();
      expect(sender.deliver).not.toHaveBeenCalled();
    });

    it('is refused by the same limits and lock as send', async () => {
      redis.set.mockResolvedValueOnce(null);
      redis.ttl.mockResolvedValueOnce(20);
      await expect(failure(service.sendDecoy(target))).resolves.toHaveProperty(
        'code',
        ErrorCode.RATE_LIMITED,
      );
      redis.get.mockResolvedValueOnce('10');
      redis.ttl.mockResolvedValueOnce(600);
      await expect(failure(service.sendDecoy(target))).resolves.toHaveProperty(
        'code',
        ErrorCode.OTP_LOCKED,
      );
    });

    it('never stores the known test code', async () => {
      const testTarget: OtpTarget = { purpose: 'login', channel: 'whatsapp', to: '+919000000009' };
      await service.send(testTarget);
      await service.sendDecoy(testTarget);
      const [testHash, decoyHash] = [0, 1].map(
        (call) => argOf<{ hash: string }>(multi.hset, call, 1).hash,
      );
      expect(decoyHash).not.toBe(testHash);
    });
  });

  describe('test phones (OTP_TEST_PHONES)', () => {
    const testTarget: OtpTarget = { purpose: 'login', channel: 'whatsapp', to: '+919000000009' };

    it('stores the fixed test code without a WhatsApp message, limits or the lock', async () => {
      redis.get.mockResolvedValue('99');
      await service.send(testTarget);
      await service.send(testTarget);
      expect(sender.deliver).not.toHaveBeenCalled();
      expect(rateLimit.hit).not.toHaveBeenCalled();
      expect(redis.set).not.toHaveBeenCalled();

      // The stored hash is the hash of the fixed code; wrong codes aren't counted.
      const stored = argOf<{ hash: string }>(multi.hset, 0, 1).hash;
      redis.eval.mockResolvedValue([0, 0]);
      await service.verify(testTarget, '424242');
      expect(argOf<string>(redis.eval, 0, 4)).toBe(stored);
      expect(argOf<number>(redis.eval, 0, 6)).toBe(0);
    });

    it('logs the fixed code, since no message goes out', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      await service.send(testTarget);
      expect(warn).toHaveBeenCalledWith('[OTP test phone] login code for +919000000009: 424242');
      warn.mockRestore();
    });

    it('treats other numbers normally', async () => {
      await service.send(target);
      expect(sender.deliver).toHaveBeenCalled();
      expect(rateLimit.hit).toHaveBeenCalled();
    });
  });

  describe('verify', () => {
    it('checks the code and the per-contact wrong-code count in one script', async () => {
      redis.eval.mockResolvedValue([0, 0]);
      await expect(failure(service.verify(target, '123456'))).resolves.toBeNull();
      const args = (redis.eval.mock.calls[0] as unknown[]).slice(1);
      expect(args).toEqual([
        2,
        'otp:login:whatsapp:+919000000001',
        FAIL_KEY,
        expect.any(String),
        OTP.MAX_VERIFY_ATTEMPTS,
        OTP.MAX_FAILED_PER_CONTACT,
        OTP.FAIL_WINDOW_SECONDS,
      ]);
    });

    it('counts wrong codes per phone/email, not per purpose', async () => {
      redis.eval.mockResolvedValue([0, 0]);
      await service.verify({ ...target, purpose: 'account_delete' }, '123456');
      expect(argOf<string>(redis.eval, 0, 3)).toBe(FAIL_KEY);
    });

    it('hashes the same code differently per purpose, channel and recipient', async () => {
      redis.eval.mockResolvedValue([0, 0]);
      await service.verify(target, '123456');
      await service.verify({ ...target, purpose: 'owner_signup' }, '123456');
      await service.verify({ ...target, to: '+919000000002' }, '123456');
      const hashes = [0, 1, 2].map((call) => argOf<string>(redis.eval, call, 4));
      expect(new Set(hashes).size).toBe(3);
    });

    it('maps script results to OTP errors', async () => {
      redis.eval.mockResolvedValueOnce([-1, 0]);
      expect((await failure(service.verify(target, '123456')))?.code).toBe(ErrorCode.OTP_EXPIRED);

      redis.eval.mockResolvedValueOnce([-2, 0]);
      expect((await failure(service.verify(target, '123456')))?.code).toBe(
        ErrorCode.OTP_TOO_MANY_ATTEMPTS,
      );

      redis.eval.mockResolvedValueOnce([-3, 900]);
      const locked = await failure(service.verify(target, '123456'));
      expect(locked?.code).toBe(ErrorCode.OTP_LOCKED);
      expect(locked?.getStatus()).toBe(429);
      expect(locked?.details).toEqual({ retryAfter: 900 });

      redis.eval.mockResolvedValueOnce([1, 3]);
      const error = await failure(service.verify(target, '123456'));
      expect(error).toBeInstanceOf(AppError);
      expect(error?.code).toBe(ErrorCode.OTP_INVALID);
      expect(error?.details).toEqual({ attemptsLeft: 3 });
    });
  });

  it.each([
    [30, '1 minute'],
    [125, '3 minutes'],
    [3600, '1 hour'],
    [3601, '2 hours'],
    [86400, '24 hours'],
  ])('waitText(%i) → %s', (seconds, text) => {
    expect(waitText(seconds)).toBe(text);
  });
  describe('login groups (audit S1)', () => {
    const contact = 'admin@adsapp.in';
    const adminLogin: OtpTarget = { purpose: 'admin_login', channel: 'email', to: contact };
    const publicLogin: OtpTarget = { purpose: 'login', channel: 'email', to: contact };

    it('counts admin login codes apart from public ones', async () => {
      await service.send(adminLogin);
      expect(redis.set).toHaveBeenCalledWith(
        `otp:resend:admin:email:${contact}`,
        '1',
        'EX',
        30,
        'NX',
      );
      expect(rateLimit.hit).toHaveBeenCalledWith(`otp:send:admin:email:${contact}`, 3, 600);
      expect(rateLimit.hit).toHaveBeenCalledWith(`otp:send:day:admin:email:${contact}`, 10, 86400);
      expect(redis.get).toHaveBeenCalledWith(`otp:fail:admin:email:${contact}`);
    });

    it('public sends that used up the day never block the admin login code', async () => {
      counts[`otp:send:day:email:${contact}`] = OTP.SENDS_PER_DAY;
      await expect(failure(service.send(publicLogin))).resolves.toHaveProperty(
        'code',
        ErrorCode.RATE_LIMITED,
      );
      await expect(service.send(adminLogin)).resolves.toEqual({ expiresIn: 300, resendIn: 30 });
      expect(sender.deliver).toHaveBeenCalledTimes(1);
    });

    it('wrong public codes never lock the admin login', async () => {
      redis.eval.mockResolvedValue([1, 4]);
      await failure(service.verify(publicLogin, '000000'));
      await failure(service.verify(adminLogin, '000000'));
      expect(argOf<string>(redis.eval, 0, 3)).toBe(`otp:fail:email:${contact}`);
      expect(argOf<string>(redis.eval, 1, 3)).toBe(`otp:fail:admin:email:${contact}`);
    });
  });
});
