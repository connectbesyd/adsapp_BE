import { createHmac, randomInt } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError } from '../../../common/errors/app-error';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service';
import { type Env } from '../../../config/env.schema';
import { REDIS } from '../../../infra/redis/redis.module';
import { OTP } from '../auth.constants';
import { OtpSender } from './otp-sender.service';

export type OtpChannel = 'sms' | 'email';
export type OtpPurpose = 'login' | 'owner_signup' | 'admin_login';

export interface OtpTarget {
  purpose: OtpPurpose;
  channel: OtpChannel;
  /** E.164 phone or lower-case email. */
  to: string;
}

/**
 * Atomic check of a stored OTP hash.
 * Returns 0 = match (key deleted), -1 = no active code, -2 = too many attempts
 * (key deleted), n > 0 = wrong code with n attempts left.
 */
const VERIFY_SCRIPT = `
local stored = redis.call('HGET', KEYS[1], 'hash')
if not stored then return -1 end
if stored == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 0
end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
local max = tonumber(ARGV[2])
if attempts >= max then
  redis.call('DEL', KEYS[1])
  return -2
end
return max - attempts
`;

/**
 * One-time codes (CLAUDE.md rule 12): 6 digits, 5-minute TTL, stored only as an
 * HMAC in Valkey, max 3 sends per identifier per 10 minutes, max 5 wrong tries.
 * Sending a new code replaces the previous one. Test phones (OTP_TEST_PHONES,
 * not in production) always get OTP_TEST_CODE, without SMS or send limits.
 */
@Injectable()
export class OtpService {
  private readonly secret: string;
  /** OTP_TEST_PHONES → OTP_TEST_CODE (never set in production; see env.schema). */
  private readonly testPhones: ReadonlySet<string>;
  private readonly testCode: string;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly rateLimit: RateLimitService,
    private readonly sender: OtpSender,
    config: ConfigService<Env, true>,
  ) {
    this.secret = config.get('OTP_SECRET', { infer: true });
    this.testPhones = new Set(config.get('OTP_TEST_PHONES', { infer: true }));
    this.testCode = config.get('OTP_TEST_CODE', { infer: true });
  }

  /** Generates, stores and delivers a code. Returns seconds until it expires. */
  async send(target: OtpTarget): Promise<number> {
    const isTestPhone = target.channel === 'sms' && this.testPhones.has(target.to);
    if (!isTestPhone) {
      this.sender.assertAvailable(target.channel);
      await this.rateLimit.consume(
        `otp:send:${target.channel}:${target.to}`,
        OTP.SENDS_PER_IDENTIFIER,
        OTP.SEND_WINDOW_SECONDS,
        'Too many codes requested. Try again in a few minutes.',
      );
    }

    const code = isTestPhone
      ? this.testCode
      : randomInt(0, 10 ** OTP.LENGTH)
          .toString()
          .padStart(OTP.LENGTH, '0');
    const key = this.key(target);
    await this.redis
      .multi()
      .del(key)
      .hset(key, { hash: this.hash(target, code), attempts: 0 })
      .expire(key, OTP.TTL_SECONDS)
      .exec();

    if (isTestPhone) return OTP.TTL_SECONDS;
    try {
      await this.sender.deliver(target, code);
    } catch (error) {
      await this.redis.del(key);
      throw error;
    }
    return OTP.TTL_SECONDS;
  }

  /** Consumes the code if it matches; throws OTP_* errors otherwise. */
  async verify(target: OtpTarget, code: string): Promise<void> {
    const result = Number(
      await this.redis.eval(
        VERIFY_SCRIPT,
        1,
        this.key(target),
        this.hash(target, code),
        OTP.MAX_VERIFY_ATTEMPTS,
      ),
    );

    if (result === 0) return;
    if (result === -1) {
      throw new AppError(
        ErrorCode.OTP_EXPIRED,
        'This code has expired. Request a new one.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (result === -2) {
      throw new AppError(
        ErrorCode.OTP_TOO_MANY_ATTEMPTS,
        'Too many wrong codes. Request a new one.',
        HttpStatus.BAD_REQUEST,
      );
    }
    throw new AppError(
      ErrorCode.OTP_INVALID,
      'Wrong code. Please check and try again.',
      HttpStatus.BAD_REQUEST,
      {
        attemptsLeft: result,
      },
    );
  }

  private key({ purpose, channel, to }: OtpTarget): string {
    return `otp:${purpose}:${channel}:${to}`;
  }

  /** Bound to purpose + channel + recipient so a code can't be replayed elsewhere. */
  private hash({ purpose, channel, to }: OtpTarget, code: string): string {
    return createHmac('sha256', this.secret)
      .update(`${purpose}:${channel}:${to}:${code}`)
      .digest('hex');
  }
}
