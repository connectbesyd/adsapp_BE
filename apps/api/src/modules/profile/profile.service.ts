import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type contactSendSchema,
  ErrorCode,
  isAdminRole,
  type OtpSent,
  type Profile,
  type updateProfileSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { OtpService, type OtpTarget } from '../auth/otp/otp.service';
import { TokenService } from '../auth/tokens/token.service';
import { anonymizeUser } from './account-deletion';

type Contact = z.output<typeof contactSendSchema>;
type Update = z.output<typeof updateProfileSchema>;
type Channel = 'sms' | 'email';

const profileSelect = {
  id: true,
  name: true,
  phone: true,
  phoneVerifiedAt: true,
  email: true,
  emailVerifiedAt: true,
  role: true,
  notifyOffers: true,
  googleSub: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

/** Per-IP limit on contact-change and delete codes, on top of the OTP rules. */
const SEND_LIMIT = { limit: 20, windowSeconds: 600 };

const inUse = (channel: Channel) =>
  channel === 'sms'
    ? new AppError(
        ErrorCode.PHONE_IN_USE,
        'This number belongs to another Adsapp account.',
        HttpStatus.CONFLICT,
      )
    : new AppError(
        ErrorCode.EMAIL_IN_USE,
        'This email belongs to another Adsapp account.',
        HttpStatus.CONFLICT,
      );

/**
 * The user's own profile (U-18) and account deletion (U-20). Phone and email
 * changes are proved by an OTP sent to the new contact. Deleting the account
 * removes personal data (DPDP Act 2023) but keeps an anonymous row, so shops
 * keep their coupon and order counts.
 */
@Injectable()
export class ProfileService {
  private readonly logger = new Logger(ProfileService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async get(userId: string): Promise<Profile> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: profileSelect,
    });
    return toProfile(user);
  }

  async update(userId: string, input: Update): Promise<Profile> {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.notifyOffers !== undefined && { notifyOffers: input.notifyOffers }),
      },
      select: profileSelect,
    });
    return toProfile(user);
  }

  /** Step 1 of adding or changing a phone/email: checks it is free, then sends a code to it. */
  async sendContactCode(userId: string, contact: Contact, ip: string | null): Promise<OtpSent> {
    await this.rateLimit.consumePerIp('contact-otp', ip, SEND_LIMIT);
    const otpTarget = target('contact_change', contact);
    if ((await this.checkContact(this.prisma, userId, contact)) === 'admin') {
      // "Code sent" with no code, so this form can't be used to find admin accounts.
      this.logger.warn(`Contact change tried with an admin ${contact.channel} (user ${userId})`);
      return this.otp.sendDecoy(otpTarget);
    }
    return this.otp.send(otpTarget);
  }

  /** Step 2: the code proves the new contact; it replaces the old one. */
  async verifyContact(userId: string, contact: Contact, code: string): Promise<Profile> {
    await this.otp.verify(target('contact_change', contact), code);
    const now = new Date();
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        // An admin contact can't get here (its code was never sent); refuse anyway.
        if ((await this.checkContact(tx, userId, contact)) === 'admin')
          throw inUse(contact.channel);
        return tx.user.update({
          where: { id: userId },
          data:
            contact.channel === 'sms'
              ? { phone: contact.phone, phoneVerifiedAt: now }
              : { email: contact.email, emailVerifiedAt: now },
          select: profileSelect,
        });
      });
      return toProfile(user);
    } catch (error) {
      if (isUniqueViolation(error)) throw inUse(contact.channel);
      throw error;
    }
  }

  /** Step 1 of deleting the account: a code to one of the user's own contacts. */
  async sendDeleteCode(userId: string, channel: Channel, ip: string | null): Promise<OtpSent> {
    await this.rateLimit.consumePerIp('delete-otp', ip, SEND_LIMIT);
    const to = await this.deletableContact(userId, channel);
    return this.otp.send({ purpose: 'account_delete', channel, to });
  }

  /**
   * Step 2: removes personal data (U-20, rule 13; see anonymizeUser): follows,
   * saved locations, push tokens, notifications, staff access, the address
   * copied onto past orders; unused coupons expire; every session ends.
   * The same phone or email can sign up again later as a new account.
   */
  async deleteAccount(userId: string, channel: Channel, code: string): Promise<void> {
    const to = await this.deletableContact(userId, channel);
    await this.otp.verify({ purpose: 'account_delete', channel, to }, code);

    await this.prisma.$transaction(async (tx) => {
      const shop = await tx.shop.findUnique({ where: { ownerId: userId }, select: { id: true } });
      if (shop) throw ownerBlocked();
      await anonymizeUser(tx, userId);
    });
    await this.tokens.revokeAllForUser(userId);
  }

  private async deletableContact(userId: string, channel: Channel): Promise<string> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { phone: true, email: true, shop: { select: { id: true } } },
    });
    if (user.shop) throw ownerBlocked();
    const to = channel === 'sms' ? user.phone : user.email;
    if (!to) {
      throw new AppError(
        ErrorCode.CONTACT_MISSING,
        channel === 'sms' ? 'Your account has no phone number.' : 'Your account has no email.',
        HttpStatus.BAD_REQUEST,
      );
    }
    return to;
  }

  /**
   * Another account's phone/email is in use; an admin's is answered as if free
   * ('admin': no code is sent) so the form doesn't reveal admin accounts.
   */
  private async checkContact(
    db: Pick<PrismaService, 'user'>,
    userId: string,
    contact: Contact,
  ): Promise<'free' | 'admin'> {
    const where = contact.channel === 'sms' ? { phone: contact.phone } : { email: contact.email };
    const owner = await db.user.findUnique({ where, select: { id: true, role: true } });
    if (!owner || owner.id === userId) return 'free';
    if (isAdminRole(owner.role)) return 'admin';
    throw inUse(contact.channel);
  }
}

function target(purpose: 'contact_change', contact: Contact): OtpTarget {
  return contact.channel === 'sms'
    ? { purpose, channel: 'sms', to: contact.phone }
    : { purpose, channel: 'email', to: contact.email };
}

function ownerBlocked(): AppError {
  return new AppError(
    ErrorCode.ACCOUNT_DELETE_BLOCKED,
    'This account owns a shop. Contact support to close the shop first.',
    HttpStatus.CONFLICT,
  );
}

function toProfile(u: Prisma.UserGetPayload<{ select: typeof profileSelect }>): Profile {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    phoneVerified: u.phoneVerifiedAt !== null,
    email: u.email,
    emailVerified: u.emailVerifiedAt !== null,
    role: u.role,
    notifyOffers: u.notifyOffers,
    hasGoogle: u.googleSub !== null,
    createdAt: u.createdAt.toISOString(),
  };
}
