import { randomBytes } from 'node:crypto';
import { HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { ErrorCode, type staffLoginSchema } from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { ClientInfo } from '../../common/http/client-info';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { authUserSelect, type LoginOutcome, toLoginOutcome } from './auth-result';
import { IP_LIMITS, STAFF_LOCKOUT } from './auth.constants';
import { hashPassword, verifyPassword } from './staff-password';
import { TokenService } from './tokens/token.service';

type StaffLogin = z.output<typeof staffLoginSchema>;

/** One answer for an unknown login ID and a wrong password. */
const invalidCredentials = () =>
  new AppError(
    ErrorCode.INVALID_CREDENTIALS,
    'Wrong login ID or password.',
    HttpStatus.UNAUTHORIZED,
  );

const samePassword = () =>
  new AppError(
    ErrorCode.VALIDATION_FAILED,
    'Choose a new password, not the one you were given.',
    HttpStatus.BAD_REQUEST,
    { field: 'newPassword' },
  );

const credentialSelect = {
  id: true,
  passwordHash: true,
  mustChangePassword: true,
  failedAttempts: true,
  lockedUntil: true,
  disabledAt: true,
  passwordChangedAt: true,
  user: { select: { ...authUserSelect, status: true, consentAt: true } },
} as const;

/**
 * Staff login (S-18): the login ID and password the shop owner made. A
 * temporary password must be replaced at the first login. 10 wrong passwords
 * from one IP lock that IP out of that login ID for 15 minutes (so a stranger
 * can't lock the real person out); 100 from all IPs together lock the login
 * ID itself. The owner's reset unlocks both.
 */
@Injectable()
export class StaffAuthService implements OnModuleInit {
  /** Verified against when the login ID is unknown, so timing doesn't reveal logins. */
  private dummyHash = '';

  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyHash = await hashPassword(randomBytes(16).toString('hex'));
  }

  async login(input: StaffLogin, client: ClientInfo): Promise<LoginOutcome> {
    await this.rateLimit.consumePerIp('staff-login', client.ip, IP_LIMITS.STAFF_LOGIN);

    const staff = await this.prisma.shopStaff.findUnique({
      where: { loginId: input.loginId },
      select: credentialSelect,
    });
    if (!staff) {
      await verifyPassword(this.dummyHash, input.password);
      throw invalidCredentials();
    }
    await this.checkPassword(staff, input.password, client.ip);

    const { user } = staff;
    if (user.status !== 'active') {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This login is disabled.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (staff.disabledAt) throw staffDisabled();

    const now = new Date();
    if (staff.mustChangePassword) {
      if (!input.newPassword) {
        throw new AppError(
          ErrorCode.PASSWORD_CHANGE_REQUIRED,
          'Choose your own password to continue.',
          HttpStatus.FORBIDDEN,
        );
      }
      if (input.newPassword === input.password) throw samePassword();
      await this.prisma.shopStaff.update({
        where: { id: staff.id },
        data: {
          passwordHash: await hashPassword(input.newPassword),
          mustChangePassword: false,
          passwordChangedAt: now,
        },
      });
    }

    const isFirstLogin = user.consentAt === null;
    await this.prisma.user.update({
      where: { id: user.id },
      // Consent is given with the first new password (the schema requires it).
      data: { lastLoginAt: now, ...(isFirstLogin && { consentAt: now }) },
    });
    const tokens = await this.tokens.issue(user, client);
    const { status: _status, consentAt: _consentAt, ...authUser } = user;
    return toLoginOutcome(authUser, tokens, isFirstLogin);
  }

  /**
   * The logged-in staff member replaces their password. Every session ends
   * (other devices too); the caller gets a fresh one.
   */
  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    client: ClientInfo,
  ): Promise<LoginOutcome> {
    await this.rateLimit.consumePerIp('staff-login', client.ip, IP_LIMITS.STAFF_LOGIN);
    const staff = await this.prisma.shopStaff.findUnique({
      where: { userId },
      select: credentialSelect,
    });
    if (!staff) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'This is only for staff logins.',
        HttpStatus.FORBIDDEN,
      );
    }
    await this.checkPassword(staff, currentPassword, client.ip);
    if (newPassword === currentPassword) throw samePassword();

    await this.prisma.shopStaff.update({
      where: { id: staff.id },
      data: {
        passwordHash: await hashPassword(newPassword),
        mustChangePassword: false,
        passwordChangedAt: new Date(),
      },
    });
    await this.tokens.revokeAllForUser(userId);
    const tokens = await this.tokens.issue(staff.user, client);
    const { status: _status, consentAt: _consentAt, ...authUser } = staff.user;
    return toLoginOutcome(authUser, tokens, false);
  }

  /**
   * Lockouts, then the password; counts wrong ones and clears the counts on
   * success. The per-IP count is keyed by the last password change, so the
   * owner's reset (or the staff member's own change) starts it from zero.
   */
  private async checkPassword(
    staff: {
      id: string;
      passwordHash: string;
      failedAttempts: number;
      lockedUntil: Date | null;
      passwordChangedAt: Date | null;
    },
    password: string,
    ip: string | null,
  ): Promise<void> {
    const now = new Date();
    const ipKey = `staff-fail:${staff.id}:${staff.passwordChangedAt?.getTime() ?? 0}:${ip ?? 'unknown'}`;

    const locked = await this.rateLimit.peek(ipKey);
    if (locked.count >= STAFF_LOCKOUT.MAX_FAILED_PER_IP) throw accountLocked(locked.retryAfter);
    if (staff.lockedUntil && staff.lockedUntil > now) {
      throw accountLocked(Math.ceil((staff.lockedUntil.getTime() - now.getTime()) / 1000));
    }

    if (!(await verifyPassword(staff.passwordHash, password))) {
      await this.rateLimit.hit(ipKey, STAFF_LOCKOUT.MAX_FAILED_PER_IP, STAFF_LOCKOUT.LOCK_SECONDS);
      const { failedAttempts } = await this.prisma.shopStaff.update({
        where: { id: staff.id },
        data: { failedAttempts: { increment: 1 } },
        select: { failedAttempts: true },
      });
      if (failedAttempts >= STAFF_LOCKOUT.MAX_FAILED_PASSWORDS) {
        await this.prisma.shopStaff.update({
          where: { id: staff.id },
          data: {
            failedAttempts: 0,
            lockedUntil: new Date(now.getTime() + STAFF_LOCKOUT.LOCK_SECONDS * 1000),
          },
        });
      }
      throw invalidCredentials();
    }

    await this.rateLimit.reset(ipKey);
    if (staff.failedAttempts > 0 || staff.lockedUntil) {
      await this.prisma.shopStaff.update({
        where: { id: staff.id },
        data: { failedAttempts: 0, lockedUntil: null },
      });
    }
  }
}

function accountLocked(retryAfter: number): AppError {
  return new AppError(
    ErrorCode.ACCOUNT_LOCKED,
    'Too many wrong passwords. Try again later, or ask the shop owner to reset your password.',
    HttpStatus.TOO_MANY_REQUESTS,
    { retryAfter },
  );
}

function staffDisabled(): AppError {
  return new AppError(
    ErrorCode.STAFF_DISABLED,
    "Your staff login is paused because the shop's plan doesn't include staff. Ask the shop owner to upgrade.",
    HttpStatus.FORBIDDEN,
  );
}
