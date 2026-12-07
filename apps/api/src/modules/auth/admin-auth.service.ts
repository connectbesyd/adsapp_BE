import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { type AdminChallenge, ADMIN_ROLES, ErrorCode } from '@adsapp/shared';
import * as argon2 from 'argon2';
import type Redis from 'ioredis';
import { AppError } from '../../common/errors/app-error';
import type { ClientInfo } from '../../common/http/client-info';
import { ipKey } from '../../common/rate-limit/ip-key';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { authUserSelect, type LoginOutcome, toLoginOutcome } from './auth-result';
import { ADMIN_CHALLENGE_TTL_SECONDS, ADMIN_LOCKOUT, IP_LIMITS } from './auth.constants';
import { OtpService } from './otp/otp.service';
import { TokenService } from './tokens/token.service';
import { TurnstileService } from './turnstile.service';

interface Challenge {
  userId: string;
  email: string;
}

const invalidCredentials = () =>
  new AppError(ErrorCode.INVALID_CREDENTIALS, 'Wrong email or password.', HttpStatus.UNAUTHORIZED);

const challengeExpired = () =>
  new AppError(
    ErrorCode.OTP_EXPIRED,
    'This code has expired. Log in again.',
    HttpStatus.BAD_REQUEST,
  );

const accountLocked = (retryAfter: number) =>
  new AppError(
    ErrorCode.ACCOUNT_LOCKED,
    'Too many wrong passwords. Try again later.',
    HttpStatus.TOO_MANY_REQUESTS,
    { retryAfter },
  );

const captchaRequired = (siteKey: string | undefined, failed: boolean) =>
  new AppError(
    ErrorCode.CAPTCHA_REQUIRED,
    failed
      ? "The check didn't pass. Please confirm you're human again, then log in."
      : "Please confirm you're human, then log in.",
    HttpStatus.FORBIDDEN,
    { siteKey },
  );

/** Wrong-password counters for a typed email (ADMIN_LOCKOUT). */
interface FailKeys {
  perIp: string;
  account: string;
}

function failKeys(email: string, ip: string | null): FailKeys {
  return {
    perIp: `admin-fail:ip:${email}:${ip ? ipKey(ip) : 'unknown'}`,
    account: `admin-fail:${email}`,
  };
}

/**
 * Admin login (A-01): email + password (argon2), then an email OTP. Wrong
 * passwords lock that IP out of the email after 5 (15 minutes); after 10
 * from all IPs in an hour the email needs the Turnstile check, never a lock
 * (ADMIN_LOCKOUT). Unknown emails are counted and answered the same way, so
 * neither the answer nor the timing shows which emails are admins'. Successful logins record the IP
 * and device and write an activity-log entry. Idle logout is enforced by the
 * short admin refresh lifetime (ADMIN_IDLE_TIMEOUT).
 */
@Injectable()
export class AdminAuthService implements OnModuleInit {
  /** Verified against when the email is unknown, so timing doesn't reveal accounts. */
  private dummyHash = '';

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly rateLimit: RateLimitService,
    private readonly turnstile: TurnstileService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await argon2.hash(randomBytes(16).toString('hex'));
  }

  /** Step 1: checks the password and emails an OTP. Returns the challenge id. */
  async login(
    email: string,
    password: string,
    client: ClientInfo,
    captchaToken?: string,
  ): Promise<AdminChallenge> {
    await this.rateLimit.consumePerIp('admin-login', client.ip, IP_LIMITS.ADMIN_LOGIN);

    const keys = failKeys(email, client.ip);
    await this.checkLimits(keys, client.ip, captchaToken);

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true, status: true, adminCredential: true },
    });
    const credential = user && ADMIN_ROLES.includes(user.role) ? user.adminCredential : null;
    // No password yet = invite pending (A-02): same answer as an unknown email.
    let passwordOk = false;
    if (credential?.passwordHash) {
      passwordOk = await argon2.verify(credential.passwordHash, password);
    } else {
      await argon2.verify(this.dummyHash, password); // same time as a real check
    }
    if (!user || !passwordOk) {
      await this.countFailure(keys);
      throw invalidCredentials();
    }

    if (user.status !== 'active') {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is disabled.',
        HttpStatus.FORBIDDEN,
      );
    }
    // The email-wide count runs out on its own, so a spread-out attack
    // can't restart it by waiting for the real admin to log in.
    await this.rateLimit.reset(keys.perIp);

    // A-01 requires the OTP for every admin login.
    const sent = await this.otp.send({ purpose: 'admin_login', channel: 'email', to: email });
    const challengeId = randomBytes(24).toString('base64url');
    const challenge: Challenge = { userId: user.id, email };
    await this.redis.set(
      challengeKey(challengeId),
      JSON.stringify(challenge),
      'EX',
      ADMIN_CHALLENGE_TTL_SECONDS,
    );
    return { challengeId, ...sent };
  }

  /** This IP's lock for the email, then the Turnstile check once the email has many wrong tries. */
  private async checkLimits(
    keys: FailKeys,
    ip: string | null,
    captchaToken: string | undefined,
  ): Promise<void> {
    const [perIp, account] = await Promise.all([
      this.rateLimit.peek(keys.perIp),
      this.rateLimit.peek(keys.account),
    ]);
    if (perIp.count >= ADMIN_LOCKOUT.MAX_FAILED_PER_IP) throw accountLocked(perIp.retryAfter);
    if (account.count < ADMIN_LOCKOUT.CAPTCHA_AFTER_FAILED || !this.turnstile.enabled) return;
    if (!captchaToken) throw captchaRequired(this.turnstile.siteKey, false);
    if (!(await this.turnstile.verify(captchaToken, ip))) {
      throw captchaRequired(this.turnstile.siteKey, true);
    }
  }

  private async countFailure(keys: FailKeys): Promise<void> {
    await Promise.all([
      this.rateLimit.hit(keys.perIp, ADMIN_LOCKOUT.MAX_FAILED_PER_IP, ADMIN_LOCKOUT.LOCK_SECONDS),
      this.rateLimit.hit(
        keys.account,
        ADMIN_LOCKOUT.CAPTCHA_AFTER_FAILED,
        ADMIN_LOCKOUT.CAPTCHA_WINDOW_SECONDS,
      ),
    ]);
  }

  /** Step 2: checks the emailed OTP and starts an admin session. */
  async verify(challengeId: string, code: string, client: ClientInfo): Promise<LoginOutcome> {
    await this.rateLimit.consumePerIp('otp-verify', client.ip, IP_LIMITS.OTP_VERIFY);
    const raw = await this.redis.get(challengeKey(challengeId));
    if (!raw) throw challengeExpired();
    const challenge = JSON.parse(raw) as Challenge;

    await this.otp.verify({ purpose: 'admin_login', channel: 'email', to: challenge.email }, code);
    await this.redis.del(challengeKey(challengeId));

    // The account may have been disabled between the two steps.
    const current = await this.prisma.user.findUnique({
      where: { id: challenge.userId },
      select: { role: true, status: true },
    });
    if (!current || current.status !== 'active' || !ADMIN_ROLES.includes(current.role)) {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is disabled.',
        HttpStatus.FORBIDDEN,
      );
    }

    const now = new Date();
    const user = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: challenge.userId },
        data: {
          lastLoginAt: now,
          adminCredential: { update: { lastLoginAt: now, lastLoginIp: client.ip } },
        },
        select: authUserSelect,
      });
      await tx.activityLog.create({
        data: {
          actorId: updated.id,
          action: 'admin.login',
          targetType: 'user',
          targetId: updated.id,
          ip: client.ip,
          after: { userAgent: client.userAgent },
        },
      });
      return updated;
    });

    const tokens = await this.tokens.issue(user, client);
    return toLoginOutcome(user, tokens, false);
  }
}

function challengeKey(id: string): string {
  return `admin:challenge:${id}`;
}
