import { randomBytes } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError } from '../../common/errors/app-error';
import type { ClientInfo } from '../../common/http/client-info';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { authUserSelect, type LoginOutcome, toLoginOutcome } from './auth-result';
import { IP_LIMITS, SIGNUP_TOKEN_TTL_SECONDS } from './auth.constants';
import { type GoogleIdentity, GoogleIdentityService } from './google/google-identity.service';
import { OtpService } from './otp/otp.service';
import { TokenService } from './tokens/token.service';

interface SignupTicket {
  phone: string;
}

type Db = Pick<PrismaService, 'user'>;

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
 * Shop owner sign-up (S-01, CLAUDE.md rule 2): phone OTP, then the email
 * verified by "Continue with Google" or by email OTP. Each step checks the
 * phone/email is not already registered BEFORE sending a code (or accepting
 * the Google account). Between the steps a random sign-up token in Valkey carries
 * the verified phone. An existing end-user account with the same phone is
 * upgraded to owner, so their follows and orders stay with them.
 */
@Injectable()
export class OwnerSignupService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly rateLimit: RateLimitService,
    private readonly google: GoogleIdentityService,
  ) {}

  async sendPhoneOtp(phone: string, client: ClientInfo): Promise<number> {
    await this.rateLimit.consumePerIp('otp-send', client.ip, IP_LIMITS.OTP_SEND);
    await this.assertPhoneFree(this.prisma, phone);
    return this.otp.send({ purpose: 'owner_signup', channel: 'sms', to: phone });
  }

  /** Returns a sign-up token proving the phone was verified. */
  async verifyPhone(phone: string, code: string, client: ClientInfo): Promise<string> {
    await this.rateLimit.consumePerIp('otp-verify', client.ip, IP_LIMITS.OTP_VERIFY);
    await this.otp.verify({ purpose: 'owner_signup', channel: 'sms', to: phone }, code);

    const token = randomBytes(24).toString('base64url');
    const ticket: SignupTicket = { phone };
    await this.redis.set(ticketKey(token), JSON.stringify(ticket), 'EX', SIGNUP_TOKEN_TTL_SECONDS);
    return token;
  }

  async sendEmailOtp(signupToken: string, email: string, client: ClientInfo): Promise<number> {
    await this.rateLimit.consumePerIp('otp-send', client.ip, IP_LIMITS.OTP_SEND);
    const { phone } = await this.ticket(signupToken);
    await this.assertEmailFree(this.prisma, phone, email);
    return this.otp.send({ purpose: 'owner_signup', channel: 'email', to: email });
  }

  /** Verifies the email, creates (or upgrades) the owner account and logs in. */
  async verifyEmail(
    signupToken: string,
    email: string,
    code: string,
    client: ClientInfo,
  ): Promise<LoginOutcome> {
    await this.rateLimit.consumePerIp('otp-verify', client.ip, IP_LIMITS.OTP_VERIFY);
    const { phone } = await this.ticket(signupToken);
    await this.otp.verify({ purpose: 'owner_signup', channel: 'email', to: email }, code);

    const { user, isNewUser } = await this.createOwner(phone, email);
    await this.redis.del(ticketKey(signupToken));
    const tokens = await this.tokens.issue(user, client);
    return toLoginOutcome(user, tokens, isNewUser);
  }

  /**
   * Alternative to the email OTP steps: "Continue with Google" verifies the
   * email, then creates (or upgrades) the owner account and logs in.
   */
  async verifyGoogle(
    signupToken: string,
    idToken: string,
    client: ClientInfo,
  ): Promise<LoginOutcome> {
    await this.rateLimit.consumePerIp('google', client.ip, IP_LIMITS.OTP_VERIFY);
    const { phone } = await this.ticket(signupToken);
    const identity = await this.google.verify(idToken);

    const { user, isNewUser } = await this.createOwner(phone, identity.email, identity);
    await this.redis.del(ticketKey(signupToken));
    const tokens = await this.tokens.issue(user, client);
    return toLoginOutcome(user, tokens, isNewUser);
  }

  private async createOwner(phone: string, email: string, google?: GoogleIdentity) {
    const now = new Date();
    const verified = {
      phone,
      email,
      phoneVerifiedAt: now,
      emailVerifiedAt: now,
      lastLoginAt: now,
      ...(google && { googleSub: google.sub }),
    };
    const select = { id: true, status: true, consentAt: true, name: true };
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Re-check: the state may have changed since the codes were sent.
        await this.assertPhoneFree(tx, phone);
        await this.assertEmailFree(tx, phone, email, google?.sub);

        const existing =
          (await tx.user.findUnique({ where: { phone }, select })) ??
          (google && (await tx.user.findUnique({ where: { googleSub: google.sub }, select }))) ??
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
              name: existing.name ?? google?.name ?? null,
            },
            select: authUserSelect,
          });
          return { user, isNewUser: false };
        }

        const user = await tx.user.create({
          data: { ...verified, role: 'owner', consentAt: now, name: google?.name ?? null },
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

  /** A phone that belongs to an owner, staff member or admin is taken; an end user's phone is fine. */
  private async assertPhoneFree(db: Db, phone: string): Promise<void> {
    const user = await db.user.findUnique({ where: { phone }, select: { role: true } });
    if (user && user.role !== 'user') throw alreadyRegistered('phone');
  }

  /**
   * The email (and Google account, if used) must be unused, or belong to the
   * same end-user account as the phone, or to an end user with no phone (that
   * account gets the phone).
   */
  private async assertEmailFree(
    db: Db,
    phone: string,
    email: string,
    googleSub?: string,
  ): Promise<void> {
    const select = { id: true, role: true, phone: true, googleSub: true };
    const byEmail = await db.user.findUnique({ where: { email }, select });
    const byGoogle = googleSub ? await db.user.findUnique({ where: { googleSub }, select }) : null;
    if (byEmail && byGoogle && byEmail.id !== byGoogle.id) throw emailInUse();

    const owner = byGoogle ?? byEmail;
    if (!owner) return;
    if (owner.role !== 'user') throw alreadyRegistered('email');
    if (googleSub && owner.googleSub && owner.googleSub !== googleSub) throw emailInUse();
    if (owner.phone !== null && owner.phone !== phone) throw emailInUse();
    if (owner.phone === null) {
      // The phone may already belong to a different end-user account.
      const phoneUser = await db.user.findUnique({ where: { phone }, select: { id: true } });
      if (phoneUser) throw emailInUse();
    }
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
