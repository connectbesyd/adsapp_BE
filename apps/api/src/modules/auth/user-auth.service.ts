import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type AuthUser,
  ErrorCode,
  isAdminRole,
  type OtpSent,
  type otpSendSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { ClientInfo } from '../../common/http/client-info';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { authUserSelect, type LoginOutcome, toLoginOutcome } from './auth-result';
import { IP_LIMITS } from './auth.constants';
import { type GoogleIdentity, GoogleIdentityService } from './google/google-identity.service';
import { OtpSendGate } from './otp/otp-send-gate.service';
import { OtpService, type OtpTarget } from './otp/otp.service';
import { TokenService } from './tokens/token.service';

type Contact = z.output<typeof otpSendSchema>;

/**
 * Login (U-11) by phone OTP, email OTP or "Continue with Google". End users
 * may use all three; shop owners only the OTPs (Google returns
 * OTP_LOGIN_REQUIRED). The account is created at the first successful login
 * with consent recorded (U-20). Staff logins have no phone or email, so these
 * lookups never find one; staff log in at /auth/staff (StaffAuthService).
 * An admin's phone or email gets the normal "code sent" answer but no code
 * (audit S1), so this form can't be used to find admin accounts; with no
 * code to type, verify then fails like any wrong or expired code.
 */
@Injectable()
export class UserAuthService {
  private readonly logger = new Logger(UserAuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly rateLimit: RateLimitService,
    private readonly google: GoogleIdentityService,
    private readonly sendGate: OtpSendGate,
  ) {}

  /**
   * The phone/email's own limits are checked first (read-only), so a tap
   * during the resend wait never uses up the IP's allowance; then the IP's
   * (with the human check past it, OtpSendGate).
   */
  async sendOtp(contact: Contact, client: ClientInfo, captchaToken?: string): Promise<OtpSent> {
    const otpTarget = target(contact);
    await this.otp.assertCanSend(otpTarget);
    await this.sendGate.pass(client, captchaToken);
    if (await this.isAdminContact(contact)) {
      this.logger.warn(
        `Login code asked for an admin ${contact.channel === 'email' ? 'email' : 'phone'} (ip ${client.ip ?? '?'})`,
      );
      return this.otp.sendDecoy(otpTarget);
    }
    return this.otp.send(otpTarget);
  }

  private async isAdminContact(contact: Contact): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: contact.channel === 'whatsapp' ? { phone: contact.phone } : { email: contact.email },
      select: { role: true },
    });
    return user !== null && isAdminRole(user.role);
  }

  /** Only wrong codes count against the IP (limitFailuresPerIp). */
  async verifyOtp(contact: Contact, code: string, client: ClientInfo): Promise<LoginOutcome> {
    await this.rateLimit.limitFailuresPerIp('otp-verify', client.ip, IP_LIMITS.OTP_VERIFY, () =>
      this.otp.verify(target(contact), code),
    );

    const { user, isNewUser } = await this.findOrCreate(contact);
    const tokens = await this.tokens.issue(user, client);
    return toLoginOutcome(user, tokens, isNewUser);
  }

  /**
   * Finds the account by Google id, else by the Google-verified email (and
   * links it), else creates one.
   */
  async loginWithGoogle(idToken: string, client: ClientInfo): Promise<LoginOutcome> {
    await this.rateLimit.consumePerIp('google', client.ip, IP_LIMITS.OTP_VERIFY);
    const identity = await this.google.verify(idToken);

    const { user, isNewUser } = await this.findOrCreateByGoogle(identity);
    const tokens = await this.tokens.issue(user, client);
    return toLoginOutcome(user, tokens, isNewUser);
  }

  private async findOrCreateByGoogle(
    google: GoogleIdentity,
  ): Promise<{ user: AuthUser; isNewUser: boolean }> {
    const now = new Date();
    const select = { ...authUserSelect, status: true, googleSub: true, emailVerifiedAt: true };
    const existing =
      (await this.prisma.user.findUnique({ where: { googleSub: google.sub }, select })) ??
      (await this.prisma.user.findUnique({ where: { email: google.email }, select }));

    if (existing) {
      assertEndUserAccount(existing);
      if (existing.role === 'owner' || existing.role === 'staff') {
        throw new AppError(
          ErrorCode.OTP_LOGIN_REQUIRED,
          'Shop accounts log in with their phone number or email code.',
          HttpStatus.FORBIDDEN,
        );
      }
      if (existing.googleSub && existing.googleSub !== google.sub) {
        throw new AppError(
          ErrorCode.EMAIL_IN_USE,
          'This email is linked to a different Google account. Log in with your phone number.',
          HttpStatus.CONFLICT,
        );
      }
      const user = await this.prisma.user.update({
        where: { id: existing.id },
        data: {
          googleSub: google.sub,
          lastLoginAt: now,
          ...(!existing.name && google.name && { name: google.name }),
          ...(existing.email === google.email &&
            !existing.emailVerifiedAt && { emailVerifiedAt: now }),
        },
        select: authUserSelect,
      });
      return { user, isNewUser: false };
    }

    try {
      const user = await this.prisma.user.create({
        data: {
          email: google.email,
          emailVerifiedAt: now,
          googleSub: google.sub,
          name: google.name,
          consentAt: now,
          lastLoginAt: now,
        },
        select: authUserSelect,
      });
      return { user, isNewUser: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.findOrCreateByGoogle(google);
      }
      throw error;
    }
  }

  private async findOrCreate(contact: Contact): Promise<{ user: AuthUser; isNewUser: boolean }> {
    const now = new Date();
    const where =
      contact.channel === 'whatsapp' ? { phone: contact.phone } : { email: contact.email };
    const existing = await this.prisma.user.findUnique({
      where,
      select: {
        ...authUserSelect,
        status: true,
        consentAt: true,
        phoneVerifiedAt: true,
        emailVerifiedAt: true,
      },
    });

    if (existing) {
      assertEndUserAccount(existing);
      const user = await this.prisma.user.update({
        where: { id: existing.id },
        data: {
          lastLoginAt: now,
          // Staff accounts are created by the owner; consent is given at their first login.
          ...(!existing.consentAt && { consentAt: now }),
          ...(contact.channel === 'whatsapp' &&
            !existing.phoneVerifiedAt && { phoneVerifiedAt: now }),
          ...(contact.channel === 'email' && !existing.emailVerifiedAt && { emailVerifiedAt: now }),
        },
        select: authUserSelect,
      });
      return { user, isNewUser: false };
    }

    try {
      const user = await this.prisma.user.create({
        data: {
          ...where,
          ...(contact.channel === 'whatsapp' ? { phoneVerifiedAt: now } : { emailVerifiedAt: now }),
          consentAt: now,
          lastLoginAt: now,
        },
        select: authUserSelect,
      });
      return { user, isNewUser: true };
    } catch (error) {
      // Two verifies for a brand-new contact raced; the other one created the row.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.findOrCreate(contact);
      }
      throw error;
    }
  }
}

/** Blocked accounts and admins can't use the end-user login. */
function assertEndUserAccount(user: { status: string; role: AuthUser['role'] }): void {
  if (user.status !== 'active') {
    throw new AppError(ErrorCode.ACCOUNT_BLOCKED, 'This account is blocked.', HttpStatus.FORBIDDEN);
  }
  if (isAdminRole(user.role)) {
    throw new AppError(
      ErrorCode.ADMIN_LOGIN_REQUIRED,
      'Admin accounts log in through the admin panel.',
      HttpStatus.FORBIDDEN,
    );
  }
}

function target(contact: Contact): OtpTarget {
  return contact.channel === 'whatsapp'
    ? { purpose: 'login', channel: 'whatsapp', to: contact.phone }
    : { purpose: 'login', channel: 'email', to: contact.email };
}
