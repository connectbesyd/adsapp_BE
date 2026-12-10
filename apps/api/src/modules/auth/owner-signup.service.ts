import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ErrorCode, isAdminRole, type OtpSent } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError } from '../../common/errors/app-error';
import type { ClientInfo } from '../../common/http/client-info';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { authUserSelect, type LoginOutcome, toLoginOutcome } from './auth-result';
import { IP_LIMITS, SIGNUP_TOKEN_TTL_SECONDS } from './auth.constants';
import { OtpSendGate } from './otp/otp-send-gate.service';
import { OtpService, type OtpTarget } from './otp/otp.service';
import { TokenService } from './tokens/token.service';

interface SignupTicket {
  phone: string;
}

type Db = Pick<PrismaService, 'user'>;
/** 'admin' = answered as if free, with no code sent, so sign-up never reveals an admin account. */
type ContactCheck = 'free' | 'admin';
/** `in_use`: the email is another end user's; said only after its code is verified (SEC-10). */
type EmailCheck = ContactCheck | 'in_use';

const alreadyRegistered = (what: 'phone' | 'email') =>
  new AppError(
    ErrorCode.ALREADY_REGISTERED,
    what === 'phone'
      ? 'This number is already registered with a shop on Adsapp. Log in instead.'
      : 'This email is already registered with a shop on Adsapp. Log in instead.',
    HttpStatus.CONFLICT,
    { field: what },
  );

const emailInUse = () =>
  new AppError(
    ErrorCode.EMAIL_IN_USE,
    'This email is linked to another Adsapp account. Use a different email.',
    HttpStatus.CONFLICT,
    { field: 'email' },
  );

const signupExpired = () =>
  new AppError(
    ErrorCode.SIGNUP_EXPIRED,
    'Sign-up timed out. Please verify your phone number again.',
    HttpStatus.BAD_REQUEST,
  );

/**
 * Shop owner sign-up (S-01, CLAUDE.md rule 2): phone OTP, then email OTP.
 * Shop accounts never use Google sign-in. Each step checks the phone/email is
 * not already registered BEFORE sending a code. Between the steps a random
 * sign-up token in Valkey carries the verified phone. An existing end-user
 * account with the same phone is upgraded to owner, so their follows and
 * orders stay with them.
 */
@Injectable()
export class OwnerSignupService {
  private readonly logger = new Logger(OwnerSignupService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly rateLimit: RateLimitService,
    private readonly sendGate: OtpSendGate,
  ) {}

  /** The phone's own limits first (read-only), then the IP's with the human check (OtpSendGate). */
  async sendPhoneOtp(phone: string, client: ClientInfo, captchaToken?: string): Promise<OtpSent> {
    const target: OtpTarget = { purpose: 'owner_signup', channel: 'whatsapp', to: phone };
    await this.otp.assertCanSend(target);
    await this.sendGate.pass(client, captchaToken);
    if ((await this.checkPhone(this.prisma, phone)) === 'admin') return this.decoy(target, client);
    return this.otp.send(target);
  }

  /** Returns a sign-up token proving the phone was verified. */
  async verifyPhone(phone: string, code: string, client: ClientInfo): Promise<string> {
    // Only wrong codes count against the IP.
    await this.rateLimit.limitFailuresPerIp('otp-verify', client.ip, IP_LIMITS.OTP_VERIFY, () =>
      this.otp.verify({ purpose: 'owner_signup', channel: 'whatsapp', to: phone }, code),
    );

    const token = randomBytes(24).toString('base64url');
    const ticket: SignupTicket = { phone };
    await this.redis.set(ticketKey(token), JSON.stringify(ticket), 'EX', SIGNUP_TOKEN_TTL_SECONDS);
    return token;
  }

  async sendEmailOtp(
    signupToken: string,
    email: string,
    client: ClientInfo,
    captchaToken?: string,
  ): Promise<OtpSent> {
    const { phone } = await this.ticket(signupToken);
    const target: OtpTarget = { purpose: 'owner_signup', channel: 'email', to: email };
    await this.otp.assertCanSend(target);
    await this.sendGate.pass(client, captchaToken);
    // An email that is another end user's gets a real code too: saying
    // EMAIL_IN_USE here would let anyone check who uses Adsapp by email
    // without a code (SEC-10). It is said after the code is verified.
    if ((await this.checkEmail(this.prisma, phone, email)) === 'admin') {
      return this.decoy(target, client);
    }
    return this.otp.send(target);
  }

  /** Verifies the email, creates (or upgrades) the owner account and logs in. */
  async verifyEmail(
    signupToken: string,
    email: string,
    code: string,
    client: ClientInfo,
  ): Promise<LoginOutcome> {
    // Only a bad sign-up token or a wrong code counts against the IP.
    const { phone } = await this.rateLimit.limitFailuresPerIp(
      'otp-verify',
      client.ip,
      IP_LIMITS.OTP_VERIFY,
      async () => {
        const ticket = await this.ticket(signupToken);
        await this.otp.verify({ purpose: 'owner_signup', channel: 'email', to: email }, code);
        return ticket;
      },
    );

    const { user, isNewUser } = await this.createOwner(phone, email);
    await this.redis.del(ticketKey(signupToken));
    const tokens = await this.tokens.issue(user, client);
    return toLoginOutcome(user, tokens, isNewUser);
  }

  private async createOwner(phone: string, email: string) {
    const now = new Date();
    const verified = {
      phone,
      email,
      phoneVerifiedAt: now,
      emailVerifiedAt: now,
      lastLoginAt: now,
    };
    const select = { id: true, status: true, consentAt: true, name: true };
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Re-check: the state may have changed since the codes were sent. An
        // admin contact can't get here (its code was never sent); refuse anyway.
        const emailCheck = await this.checkEmail(tx, phone, email);
        if ((await this.checkPhone(tx, phone)) === 'admin' || emailCheck === 'admin') {
          throw alreadyRegistered('email');
        }
        // Only now, after the email's code: the person has shown it is theirs.
        if (emailCheck === 'in_use') throw emailInUse();

        const existing =
          (await tx.user.findUnique({ where: { phone }, select })) ??
          (await tx.user.findUnique({ where: { email }, select }));

        if (existing) {
          if (existing.status !== 'active') {
            throw new AppError(
              ErrorCode.ACCOUNT_BLOCKED,
              'This account is blocked.',
              HttpStatus.FORBIDDEN,
            );
          }
          const user = await tx.user.update({
            where: { id: existing.id },
            data: {
              ...verified,
              role: 'owner',
              consentAt: existing.consentAt ?? now,
            },
            select: authUserSelect,
          });
          return { user, isNewUser: false };
        }

        const user = await tx.user.create({
          data: { ...verified, role: 'owner', consentAt: now },
          select: authUserSelect,
        });
        return { user, isNewUser: true };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw alreadyRegistered('phone');
      }
      throw error;
    }
  }

  /**
   * A phone that belongs to an owner or staff member is taken; an end user's is
   * fine; an admin's is answered as if free (no code sent).
   */
  private async checkPhone(db: Db, phone: string): Promise<ContactCheck> {
    const user = await db.user.findUnique({ where: { phone }, select: { role: true } });
    if (user && isAdminRole(user.role)) return 'admin';
    if (user && user.role !== 'user') throw alreadyRegistered('phone');
    return 'free';
  }

  /**
   * The email must be unused, or belong to the same end-user account as the
   * phone, or to an end user with no phone (that account gets the phone). An
   * admin's email is answered as if free (no code sent). Another end user's
   * email is `in_use`, which callers say only after the code (SEC-10).
   */
  private async checkEmail(db: Db, phone: string, email: string): Promise<EmailCheck> {
    const owner = await db.user.findUnique({
      where: { email },
      select: { id: true, role: true, phone: true },
    });
    if (!owner) return 'free';
    if (isAdminRole(owner.role)) return 'admin';
    if (owner.role !== 'user') throw alreadyRegistered('email');
    if (owner.phone !== null && owner.phone !== phone) return 'in_use';
    if (owner.phone === null) {
      // The phone may already belong to a different end-user account.
      const phoneUser = await db.user.findUnique({ where: { phone }, select: { id: true } });
      if (phoneUser) return 'in_use';
    }
    return 'free';
  }

  /** "Code sent" with no code, so the form can't be used to find admin accounts. */
  private decoy(target: OtpTarget, client: ClientInfo): Promise<OtpSent> {
    this.logger.warn(
      `Owner sign-up tried with an admin ${target.channel === 'email' ? 'email' : 'phone'} (ip ${client.ip ?? '?'})`,
    );
    return this.otp.sendDecoy(target);
  }

  private async ticket(token: string): Promise<SignupTicket> {
    const raw = await this.redis.get(ticketKey(token));
    if (!raw) throw signupExpired();
    return JSON.parse(raw) as SignupTicket;
  }
}

function ticketKey(token: string): string {
  return `signup:owner:${token}`;
}
