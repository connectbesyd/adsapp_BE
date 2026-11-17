import type { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError } from '../../../common/errors/app-error';
import type { RateLimitService } from '../../../common/rate-limit/rate-limit.service';
import type { Env } from '../../../config/env.schema';
import { OTP } from '../auth.constants';
import type { OtpSender } from './otp-sender.service';
import { OtpService, type OtpTarget } from './otp.service';
import { argOf } from '../../../testing/mock-args';

const target: OtpTarget = { purpose: 'login', channel: 'sms', to: '+919000000001' };

describe('OtpService', () => {
  const multi = { del: jest.fn(), hset: jest.fn(), expire: jest.fn(), exec: jest.fn() };
  const redis = { multi: jest.fn(() => multi), eval: jest.fn(), del: jest.fn() };
  const rateLimit = { consume: jest.fn() };
  const sender = { assertAvailable: jest.fn(), deliver: jest.fn() };
  const settings: Record<string, unknown> = {
    OTP_SECRET: 'test-otp-secret-123',
    OTP_TEST_PHONES: ['+919000000009'],
    OTP_TEST_CODE: '424242',
  };
  const config = { get: (key: string) => settings[key] } as unknown as ConfigService<Env, true>;
  let service: OtpService;

  beforeEach(() => {
    jest.clearAllMocks();
    multi.del.mockReturnValue(multi);
    multi.hset.mockReturnValue(multi);
    multi.expire.mockReturnValue(multi);
    service = new OtpService(
      redis as unknown as Redis,
      rateLimit as unknown as RateLimitService,
      sender as unknown as OtpSender,
      config,
    );
  });

  describe('send', () => {
    it('stores only a hash of a 6-digit code with a 5-minute TTL and delivers the code', async () => {
      await expect(service.send(target)).resolves.toBe(300);

      const code = argOf<string>(sender.deliver, 0, 1);
      expect(code).toMatch(/^\d{6}$/);
      const stored = argOf<{ hash: string; attempts: number }>(multi.hset, 0, 1);
      expect(stored.attempts).toBe(0);
      expect(stored.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(stored.hash).not.toContain(code);
      expect(multi.expire).toHaveBeenCalledWith('otp:login:sms:+919000000001', OTP.TTL_SECONDS);
    });

    it('allows 3 sends per identifier per 10 minutes', async () => {
      await service.send(target);
      expect(rateLimit.consume).toHaveBeenCalledWith(
        'otp:send:sms:+919000000001',
        3,
        600,
        expect.any(String),
      );
    });

    it('does not store or deliver a code when the send limit is hit', async () => {
      rateLimit.consume.mockRejectedValueOnce(new Error('limited'));
      await expect(service.send(target)).rejects.toThrow('limited');
      expect(multi.hset).not.toHaveBeenCalled();
      expect(sender.deliver).not.toHaveBeenCalled();
    });

    it('checks the channel is available before counting a send', async () => {
      sender.assertAvailable.mockImplementationOnce(() => {
        throw new Error('SMS_UNAVAILABLE');
      });
      await expect(service.send(target)).rejects.toThrow('SMS_UNAVAILABLE');
      expect(rateLimit.consume).not.toHaveBeenCalled();
    });

    it('discards the stored code when delivery fails', async () => {
      sender.deliver.mockRejectedValueOnce(new Error('smtp down'));
      await expect(service.send(target)).rejects.toThrow('smtp down');
      expect(redis.del).toHaveBeenCalledWith('otp:login:sms:+919000000001');
    });
  });

  describe('test phones (OTP_TEST_PHONES)', () => {
    const testTarget: OtpTarget = { purpose: 'login', channel: 'sms', to: '+919000000009' };

    it('stores the fixed test code without sending an SMS or counting a send', async () => {
      await service.send(testTarget);
      expect(sender.deliver).not.toHaveBeenCalled();
      expect(rateLimit.consume).not.toHaveBeenCalled();

      // The stored hash is the hash of the fixed code: verify passes it to the script.
      const stored = argOf<{ hash: string }>(multi.hset, 0, 1).hash;
      redis.eval.mockResolvedValue(0);
      await service.verify(testTarget, '424242');
      expect(argOf<string>(redis.eval, 0, 3)).toBe(stored);
    });

    it('treats other numbers normally', async () => {
      await service.send(target);
      expect(sender.deliver).toHaveBeenCalled();
      expect(rateLimit.consume).toHaveBeenCalled();
    });
  });

  describe('verify', () => {
    const codeOf = async (promise: Promise<unknown>) =>
      promise.then(
        () => 'ok',
        (e: AppError) => e.code,
      );

    it('accepts the code when the script reports a match', async () => {
      redis.eval.mockResolvedValue(0);
      await expect(codeOf(service.verify(target, '123456'))).resolves.toBe('ok');
      // Max attempts passed to the script.
      expect(argOf<number>(redis.eval, 0, 4)).toBe(OTP.MAX_VERIFY_ATTEMPTS);
    });

    it('hashes the same code differently per purpose, channel and recipient', async () => {
      redis.eval.mockResolvedValue(0);
      await service.verify(target, '123456');
      await service.verify({ ...target, purpose: 'owner_signup' }, '123456');
      await service.verify({ ...target, to: '+919000000002' }, '123456');
      const hashes = [0, 1, 2].map((call) => argOf<string>(redis.eval, call, 3));
      expect(new Set(hashes).size).toBe(3);
    });

    it('maps script results to OTP errors', async () => {
      redis.eval.mockResolvedValueOnce(-1);
      await expect(codeOf(service.verify(target, '123456'))).resolves.toBe(ErrorCode.OTP_EXPIRED);
      redis.eval.mockResolvedValueOnce(-2);
      await expect(codeOf(service.verify(target, '123456'))).resolves.toBe(
        ErrorCode.OTP_TOO_MANY_ATTEMPTS,
      );
      redis.eval.mockResolvedValueOnce(3);
      const error = await service.verify(target, '123456').catch((e: AppError) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.OTP_INVALID);
      expect((error as AppError).details).toEqual({ attemptsLeft: 3 });
    });
  });
});
