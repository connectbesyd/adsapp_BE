import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { type AdminChallenge, ADMIN_ROLES, ErrorCode } from '@adsapp/shared';
import * as argon2 from 'argon2';
import type Redis from 'ioredis';
import { AppError } from '../../common/errors/app-error';
import type { ClientInfo } from '../../common/http/client-info';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { authUserSelect, type LoginOutcome, toLoginOutcome } from './auth-result';
import { ADMIN_CHALLENGE_TTL_SECONDS, ADMIN_LOCKOUT, IP_LIMITS } from './auth.constants';
import { OtpService } from './otp/otp.service';
import { TokenService } from './tokens/token.service';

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

/**
 * Admin login (A-01): email + password (argon2), then an email OTP. Accounts
 * lock for 15 minutes after 5 wrong passwords. Successful logins record the IP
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
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await argon2.hash(randomBytes(16).toString('hex'));
  }

  /** Step 1: checks the password and emails an OTP. Returns the challenge id. */
  async login(email: string, password: string, client: ClientInfo): Promise<AdminChallenge> {
    await this.rateLimit.consumePerIp('admin-login', client.ip, IP_LIMITS.ADMIN_LOGIN);

    const user = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true, role: true, status: true, adminCredential: true },
    });
    const credential = user && ADMIN_ROLES.includes(user.role) ? user.adminCredential : null;
    // No password yet = invite pending (A-02): same answer as an unknown email.
    if (!user || !credential?.passwordHash) {
      await argon2.verify(this.dummyHash, password);
      throw invalidCredentials();
    }

    const now = new Date();
    if (credential.lockedUntil && credential.lockedUntil > now) {
      const retryAfter = Math.ceil((credential.lockedUntil.getTime() - now.getTime()) / 1000);
      throw new AppError(
        ErrorCode.ACCOUNT_LOCKED,
        'Too many wrong passwords. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfter },
      );
    }

    if (!(await argon2.verify(credential.passwordHash, password))) {
      const { failedAttempts } = await this.prisma.adminCredential.update({
        where: { userId: user.id },
        data: { failedAttempts: { increment: 1 } },
        select: { failedAttempts: true },
      });
      if (failedAttempts >= ADMIN_LOCKOUT.MAX_FAILED_PASSWORDS) {
        await this.prisma.adminCredential.update({
          where: { userId: user.id },
          data: {
            failedAttempts: 0,
            lockedUntil: new Date(now.getTime() + ADMIN_LOCKOUT.LOCK_SECONDS * 1000),
          },
        });
      }
      throw invalidCredentials();
    }

    if (user.status !== 'active') {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is disabled.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (credential.failedAttempts > 0 || credential.lockedUntil) {
      await this.prisma.adminCredential.update({
        where: { userId: user.id },
        data: { failedAttempts: 0, lockedUntil: null },
      });
    }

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
