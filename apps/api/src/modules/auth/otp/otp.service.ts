import { createHmac, randomInt } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode, indiaDate, type OtpSent } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError, rateLimited } from '../../../common/errors/app-error';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service';
import { type Env } from '../../../config/env.schema';
import { AlertService } from '../../../infra/alerts/alerts.module';
import { REDIS } from '../../../infra/redis/redis.module';
import { OTP } from '../auth.constants';
import { OtpSender } from './otp-sender.service';

/** `whatsapp`: every phone code (there is no SMS); `email`: SMTP. */
export type OtpChannel = 'email' | 'whatsapp';
export type OtpPurpose =
  | 'login'
  | 'owner_signup'
  | 'admin_login'
  | 'contact_change'
  | 'account_delete'
  | 'whatsapp_number';

export interface OtpTarget {
  purpose: OtpPurpose;
  channel: OtpChannel;
  /** E.164 phone or lower-case email. */
  to: string;
}

/**
 * Atomic check of a stored OTP hash, plus the per-contact wrong-code count.
 * KEYS: code hash, failure counter. ARGV: hash, max tries per code, max wrong
 * codes per contact (0 = don't count, test phones), counter window.
 * Returns { status, n }: 0 = match (code and counter deleted), -1 = no active
 * code, -2 = too many tries on this code (code deleted), -3 = contact locked
 * (n = seconds left), 1 = wrong code (n = tries left on this code).
 */
const VERIFY_SCRIPT = `
local maxFails = tonumber(ARGV[3])
if maxFails > 0 then
  local fails = tonumber(redis.call('GET', KEYS[2]) or '0')
  if fails >= maxFails then return { -3, redis.call('TTL', KEYS[2]) } end
end
local stored = redis.call('HGET', KEYS[1], 'hash')
if not stored then return { -1, 0 } end
if stored == ARGV[1] then
  redis.call('DEL', KEYS[1], KEYS[2])
  return { 0, 0 }
end
if maxFails > 0 then
  local fails = redis.call('INCR', KEYS[2])
  if fails == 1 then redis.call('EXPIRE', KEYS[2], ARGV[4]) end
  if fails >= maxFails then
    redis.call('DEL', KEYS[1])
    return { -3, redis.call('TTL', KEYS[2]) }
  end
end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
local max = tonumber(ARGV[2])
if attempts >= max then
  redis.call('DEL', KEYS[1])
  return { -2, 0 }
end
return { 1, max - attempts }
`;

/**
 * One-time codes (CLAUDE.md rule 12): 6 digits, 5-minute TTL, stored only as an
 * HMAC in Valkey, max 5 wrong tries per code. Sending a new code replaces the
 * previous one. Per phone/email and login group (`otpGroup`: admin login on
 * its own, every other purpose together):
 * - a wait before each resend (30 s, 1, 2, then 5 minutes),
 * - max 3 sends per 10 minutes and 10 per day,
 * - 10 wrong codes in 1 hour lock OTP for that phone/email until the hour
 *   ends (OTP_LOCKED: nothing is sent or checked); a correct code clears the count.
 * All WhatsApp codes together are capped per day (WHATSAPP_CODE_DAILY_LIMIT)
 * with a Discord alert. Test phones (OTP_TEST_PHONES, not in production)
 * always get OTP_TEST_CODE, without a message, limits or the lock.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private readonly secret: string;
  /** OTP_TEST_PHONES → OTP_TEST_CODE (never set in production; see env.schema). */
  private readonly testPhones: ReadonlySet<string>;
  private readonly testCode: string;
  private readonly codeDailyLimit: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly rateLimit: RateLimitService,
    private readonly sender: OtpSender,
    private readonly alerts: AlertService,
    config: ConfigService<Env, true>,
  ) {
    this.codeDailyLimit = config.get('WHATSAPP_CODE_DAILY_LIMIT', { infer: true });
    this.secret = config.get('OTP_SECRET', { infer: true });
    this.testPhones = new Set(config.get('OTP_TEST_PHONES', { infer: true }));
    this.testCode = config.get('OTP_TEST_CODE', { infer: true });
  }

  /** Generates, stores and delivers a code. */
  async send(target: OtpTarget): Promise<OtpSent> {
    return this.issue(target, true);
  }

  /**
   * Same checks, limits, stored code and answer as `send`, but the code is
   * never delivered, so nobody can know it and verify always fails like a
   * wrong code. Used where the true answer would reveal that a phone/email
   * belongs to an admin (owner sign-up, contact change).
   */
  async sendDecoy(target: OtpTarget): Promise<OtpSent> {
    return this.issue(target, false);
  }

  /**
   * Read-only check of this phone/email's limits (wrong-code lock, resend
   * wait, 3 per 10 minutes, 10 a day). Callers run it before counting the
   * per-IP limit, so a tap on "Resend" during the wait doesn't use up the
   * IP's allowance. It writes nothing, so a request it refuses leaves no key
   * behind and can't touch anyone's counters; `send` checks again atomically.
   */
  async assertCanSend(target: OtpTarget): Promise<void> {
    if (this.isTestPhone(target)) return;
    await this.assertNotLocked(target);
    const wait = await this.redis.ttl(resendKey(target));
    if (wait > 0) throw rateLimited(wait, `Wait ${wait} seconds before asking for a new code.`);
    const scope = contactScope(target);
    const [burst, day] = await Promise.all([
      this.rateLimit.peek(`otp:send:${scope}`),
      this.rateLimit.peek(`otp:send:day:${scope}`),
    ]);
    if (burst.count >= OTP.SENDS_PER_IDENTIFIER) {
      throw rateLimited(burst.retryAfter, 'Too many codes requested. Try again in a few minutes.');
    }
    if (day.count >= OTP.SENDS_PER_DAY) {
      throw rateLimited(day.retryAfter, "You've asked for too many codes today. Try again later.");
    }
  }

  private async issue(target: OtpTarget, deliver: boolean): Promise<OtpSent> {
    // A decoy never stores the known test code.
    if (deliver && this.isTestPhone(target)) {
      await this.store(target, this.testCode);
      // Nothing is sent to a test phone; say so in the log, like the
      // "[WhatsApp disabled]" line real numbers get in development.
      this.logger.warn(
        `[OTP test phone] ${target.purpose} code for ${target.to}: ${this.testCode}`,
      );
      return { expiresIn: OTP.TTL_SECONDS, resendIn: OTP.RESEND_WAIT_SECONDS[0] };
    }

    this.sender.assertAvailable(target.channel);
    await this.assertNotLocked(target);
    const resendIn = await this.countSend(target);
    if (target.channel === 'whatsapp') await this.takeWhatsappBudget(target);

    const code = randomInt(0, 10 ** OTP.LENGTH)
      .toString()
      .padStart(OTP.LENGTH, '0');
    await this.store(target, code);
    if (!deliver) return { expiresIn: OTP.TTL_SECONDS, resendIn };
    try {
      await this.sender.deliver(target, code);
    } catch (error) {
      // Nothing was sent: drop the code and let the user retry at once.
      await this.redis.del(this.key(target), resendKey(target));
      throw error;
    }
    return { expiresIn: OTP.TTL_SECONDS, resendIn };
  }

  /** Consumes the code if it matches; throws OTP_* errors otherwise. */
  async verify(target: OtpTarget, code: string): Promise<void> {
    const [status, n] = (await this.redis.eval(
      VERIFY_SCRIPT,
      2,
      this.key(target),
      failKey(target),
      this.hash(target, code),
      OTP.MAX_VERIFY_ATTEMPTS,
      this.isTestPhone(target) ? 0 : OTP.MAX_FAILED_PER_CONTACT,
      OTP.FAIL_WINDOW_SECONDS,
    )) as [number, number];

    switch (Number(status)) {
      case 0:
        return;
      case -1:
        throw new AppError(
          ErrorCode.OTP_EXPIRED,
          'This code has expired. Request a new one.',
          HttpStatus.BAD_REQUEST,
        );
      case -2:
        throw new AppError(
          ErrorCode.OTP_TOO_MANY_ATTEMPTS,
          'Too many wrong codes. Request a new one.',
          HttpStatus.BAD_REQUEST,
        );
      case -3:
        throw otpLocked(Number(n));
      default:
        throw new AppError(
          ErrorCode.OTP_INVALID,
          'Wrong code. Please check and try again.',
          HttpStatus.BAD_REQUEST,
          { attemptsLeft: Number(n) },
        );
    }
  }

  private async assertNotLocked(target: OtpTarget): Promise<void> {
    const key = failKey(target);
    const fails = Number(await this.redis.get(key));
    if (fails >= OTP.MAX_FAILED_PER_CONTACT) throw otpLocked(await this.redis.ttl(key));
  }

  /**
   * One count for every WhatsApp code of the day (India time), whoever asks
   * for it. It stops code pumping (thousands of numbers, each within its own
   * limits) from running up the Meta bill. Kept apart from the order-alert
   * ceiling (WHATSAPP_DAILY_LIMIT) so a flood of codes never stops shops'
   * paid alerts. The team is alerted once at 80% and once at the ceiling; past
   * it phone codes are refused until midnight (email still works). Counted
   * after the per-contact checks, so one contact can't burn the budget.
   */
  private async takeWhatsappBudget(target: OtpTarget): Promise<void> {
    const key = `whatsapp:codes:day:${indiaDate()}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 2 * OTP.DAY_SECONDS);
    const limit = this.codeDailyLimit;

    if (count === Math.ceil(limit * 0.8)) {
      void this.alerts.send(`WhatsApp codes today: ${count} of ${limit} (80%). Check for abuse.`);
    }
    if (count > limit) {
      if (count === limit + 1) {
        void this.alerts.send(
          `WhatsApp code ceiling of ${limit} reached. Phone codes are stopped until midnight (India); email codes still work.`,
        );
      }
      // Nothing was sent: let this contact try again later without the resend wait.
      await this.redis.del(resendKey(target));
      throw new AppError(
        ErrorCode.WHATSAPP_UNAVAILABLE,
        'WhatsApp codes are busy right now. Please try again later.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /**
   * Resend wait, then the 10-minute and daily limits. Returns the wait before
   * the next send.
   */
  private async countSend(target: OtpTarget): Promise<number> {
    const waitKey = resendKey(target);
    const scope = contactScope(target);
    // Claims the slot atomically so parallel requests can't both pass the wait.
    const claimed = await this.redis.set(waitKey, '1', 'EX', OTP.RESEND_WAIT_SECONDS[0], 'NX');
    if (!claimed) {
      const wait = Math.max(await this.redis.ttl(waitKey), 1);
      throw rateLimited(wait, `Wait ${wait} seconds before asking for a new code.`);
    }

    const burst = await this.rateLimit.hit(
      `otp:send:${scope}`,
      OTP.SENDS_PER_IDENTIFIER,
      OTP.SEND_WINDOW_SECONDS,
    );
    if (!burst.allowed) {
      throw rateLimited(burst.retryAfter, 'Too many codes requested. Try again in a few minutes.');
    }
    const day = await this.rateLimit.hit(
      `otp:send:day:${scope}`,
      OTP.SENDS_PER_DAY,
      OTP.DAY_SECONDS,
    );
    if (!day.allowed) {
      throw rateLimited(day.retryAfter, "You've asked for too many codes today. Try again later.");
    }

    const ladder: readonly number[] = OTP.RESEND_WAIT_SECONDS;
    const wait = ladder[Math.min(day.count, ladder.length) - 1] ?? OTP.RESEND_WAIT_SECONDS[3];
    await this.redis.expire(waitKey, wait);
    // When a limit will block the next send, say so now instead of after the wait.
    return Math.max(
      wait,
      burst.count >= OTP.SENDS_PER_IDENTIFIER ? burst.retryAfter : 0,
      day.count >= OTP.SENDS_PER_DAY ? day.retryAfter : 0,
    );
  }

  private async store(target: OtpTarget, code: string): Promise<void> {
    const key = this.key(target);
    await this.redis
      .multi()
      .del(key)
      .hset(key, { hash: this.hash(target, code), attempts: 0 })
      .expire(key, OTP.TTL_SECONDS)
      .exec();
  }

  private isTestPhone(target: OtpTarget): boolean {
    return target.channel === 'whatsapp' && this.testPhones.has(target.to);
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

/**
 * Login groups with their own send limits, resend wait and wrong-code lock
 * (audit S1). Codes sent through the public forms (login, owner sign-up,
 * contact change, account deletion) never use up or lock an admin's login
 * codes, even when someone types an admin's email there.
 */
export type OtpGroup = 'public' | 'admin';

export function otpGroup(purpose: OtpPurpose): OtpGroup {
  return purpose === 'admin_login' ? 'admin' : 'public';
}

/** Key part shared by a contact's counters inside one login group. */
function contactScope({ purpose, channel, to }: OtpTarget): string {
  return otpGroup(purpose) === 'admin' ? `admin:${channel}:${to}` : `${channel}:${to}`;
}

/** Wrong codes for this phone/email in its login group, across all its codes. */
function failKey(target: OtpTarget): string {
  return `otp:fail:${contactScope(target)}`;
}

function resendKey(target: OtpTarget): string {
  return `otp:resend:${contactScope(target)}`;
}

function otpLocked(ttl: number): AppError {
  const retryAfter = ttl > 0 ? ttl : OTP.FAIL_WINDOW_SECONDS;
  return new AppError(
    ErrorCode.OTP_LOCKED,
    `Too many wrong codes. Try again in ${waitText(retryAfter)}.`,
    HttpStatus.TOO_MANY_REQUESTS,
    { retryAfter },
  );
}

/** 125 → "3 minutes", 7200 → "2 hours". */
export function waitText(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}
