import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CODE_ENTRY_LIMIT,
  type CodeLanding,
  type coinHistoryQuerySchema,
  type CoinsPage,
  type CreatorCodeResult,
  ErrorCode,
  type MyCreatorCode,
  normaliseCreatorCode,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { SettingsService } from '../../common/settings/settings.service';
import type { Env } from '../../config/env.schema';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { moveCoins, phoneHash } from './coin-ledger';

type Tx = Prisma.TransactionClient;
type HistoryQuery = z.output<typeof coinHistoryQuerySchema>;

const DAY = 86_400_000;
const fail = (
  code: ErrorCode,
  message: string,
  status: HttpStatus,
  details?: Record<string, unknown>,
) => new AppError(code, message, status, details);
const off = () =>
  fail(ErrorCode.NOT_FOUND, 'Creator codes are not open yet.', HttpStatus.NOT_FOUND);

/** First word of the creator's name, for "You got 10 coins from ADHI". */
const shortName = (name: string | null, handle: string | null) =>
  (name ?? '').trim().split(/\s+/)[0] || (handle ?? 'a creator');

/**
 * Creator codes at sign-up and the coins wallet (CR-07 – CR-09). Only a new
 * end-user account can use a code: once, within `codeSignupWindowDays` of
 * signing up. The coins and the creator's point come only with a phone
 * verified by a WhatsApp code; each phone number gets the bonus once, ever (an HMAC of
 * the number, unique, kept after account deletion). Email and Google accounts
 * keep the code waiting until they verify a phone (`creditIfReady`, also
 * called by the profile's phone verification). 10 wrong codes in an hour lock
 * code entry for the rest of the hour.
 */
@Injectable()
export class CodeSignupsService {
  private readonly logger = new Logger(CodeSignupsService.name);
  private readonly secret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly rateLimit: RateLimitService,
    private readonly notifier: NotifierService,
    config: ConfigService<Env, true>,
  ) {
    this.secret = config.get('PHONE_HASH_SECRET', { infer: true });
  }

  /** GET /c/:code: the landing page; never says why a code isn't valid. */
  async landing(input: string, ip: string | null): Promise<CodeLanding> {
    await this.rateLimit.consumePerIp('code-landing', ip, { limit: 60, windowSeconds: 60 });
    const s = await this.settings.get();
    const code = s.creatorCodesEnabled ? await this.findCode(input) : null;
    return {
      valid: !!code,
      code: code?.code ?? null,
      creatorName: code ? shortName(code.creator.user.name, code.creator.channelHandle) : null,
      coins: s.coinsPerSignup,
    };
  }

  async mine(userId: string, now = new Date()): Promise<MyCreatorCode> {
    const s = await this.settings.get();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        role: true,
        createdAt: true,
        codeSignup: {
          select: {
            status: true,
            coins: true,
            creator: { select: { channelHandle: true, user: { select: { name: true } } } },
          },
        },
      },
    });
    const enterBy = new Date(user.createdAt.getTime() + s.codeSignupWindowDays * DAY);
    const can = s.creatorCodesEnabled && user.role === 'user' && !user.codeSignup && enterBy > now;
    const waiting = user.codeSignup?.status === 'waiting_for_phone' ? user.codeSignup : null;
    return {
      canEnterCreatorCode: can,
      enterBy: can ? enterBy.toISOString() : null,
      creatorBonusPending: waiting
        ? {
            creatorName: shortName(waiting.creator.user.name, waiting.creator.channelHandle),
            coins: s.coinsPerSignup,
          }
        : null,
    };
  }

  /** POST /me/creator-code. */
  async enter(
    userId: string,
    input: string,
    ip: string | null,
    now = new Date(),
  ): Promise<CreatorCodeResult> {
    const s = await this.settings.get();
    if (!s.creatorCodesEnabled) throw off();
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        role: true,
        status: true,
        createdAt: true,
        phone: true,
        phoneVerifiedAt: true,
        googleSub: true,
        codeSignup: { select: { id: true } },
      },
    });
    if (user.role !== 'user' || user.status !== 'active') {
      throw fail(
        ErrorCode.FORBIDDEN,
        'Creator codes are for customer accounts only.',
        HttpStatus.FORBIDDEN,
      );
    }
    await this.assertNotLocked(userId);
    if (user.createdAt.getTime() + s.codeSignupWindowDays * DAY <= now.getTime()) {
      throw fail(
        ErrorCode.CODE_WINDOW_CLOSED,
        'Creator codes are only for new accounts.',
        HttpStatus.CONFLICT,
      );
    }
    if (user.codeSignup) throw alreadyUsed();
    const code = await this.findCode(input);
    if (!code) {
      await this.countWrong(userId);
      throw fail(
        ErrorCode.CODE_INVALID,
        'This creator code doesn’t work. Check it and try again.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { field: 'code' },
      );
    }
    if (code.creatorId === userId) {
      throw fail(ErrorCode.FORBIDDEN, 'You can’t use your own code.', HttpStatus.FORBIDDEN);
    }
    if (user.phone && user.phoneVerifiedAt) {
      const used = await this.prisma.codeSignup.findUnique({
        where: { phoneHash: phoneHash(this.secret, user.phone) },
        select: { id: true },
      });
      if (used) throw alreadyUsed();
    }

    const result = await this.prisma
      .$transaction(async (tx) => {
        await tx.codeSignup.create({
          data: {
            codeId: code.id,
            creatorId: code.creatorId,
            userId,
            signupIp: ip,
            signedUpWith: user.googleSub ? 'google' : signedUpByPhone(user) ? 'phone' : 'email',
          },
        });
        return this.creditIfReady(tx, userId, now);
      })
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw alreadyUsed();
        }
        throw error;
      });

    const creatorName = shortName(code.creator.user.name, code.creator.channelHandle);
    const credited = result === 'credited';
    if (result === 'refused') throw alreadyUsed();
    await this.notifier.notify([
      {
        userId,
        type: 'coins_update',
        title: credited
          ? `You got ${s.coinsPerSignup} coins from ${creatorName}`
          : 'Add your phone number',
        body: credited
          ? 'They are in your Coins wallet. Ways to use coins are coming soon.'
          : `Add and verify your phone number to get your ${s.coinsPerSignup} coins from ${creatorName}.`,
        link: credited ? '/profile/coins' : '/profile',
      },
    ]);
    return {
      status: credited ? 'credited' : 'waiting_for_phone',
      coins: s.coinsPerSignup,
      creatorName,
    };
  }

  /**
   * Credits a waiting code once the account has a verified phone, inside the
   * caller's transaction: the phone hash is claimed (unique, so a phone gets
   * one bonus ever), the coins are added and the code's count goes up. A phone
   * that already had a bonus makes the sign-up `refused`: no coins, no point.
   * Returns what happened, or null when nothing was waiting.
   */
  async creditIfReady(
    tx: Tx,
    userId: string,
    now = new Date(),
  ): Promise<'credited' | 'refused' | 'waiting' | null> {
    const [signup] = await tx.$queryRaw<{ id: string; code_id: string }[]>`
      SELECT id, code_id FROM code_signups
      WHERE user_id = ${userId}::uuid AND status = 'waiting_for_phone' FOR UPDATE`;
    if (!signup) return null;
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { phone: true, phoneVerifiedAt: true },
    });
    if (!user.phone || !user.phoneVerifiedAt) return 'waiting';
    const hash = phoneHash(this.secret, user.phone);
    const taken = await tx.codeSignup.findUnique({
      where: { phoneHash: hash },
      select: { id: true },
    });
    if (taken) {
      await tx.codeSignup.update({ where: { id: signup.id }, data: { status: 'refused' } });
      return 'refused';
    }
    const { coinsPerSignup } = await this.settings.get(tx);
    const code = await tx.creatorCode.update({
      where: { id: signup.code_id },
      data: { signupCount: { increment: 1 } },
      select: { creator: { select: { channelHandle: true, user: { select: { name: true } } } } },
    });
    await tx.codeSignup.update({
      where: { id: signup.id },
      data: { status: 'credited', phoneHash: hash, coins: coinsPerSignup, creditedAt: now },
    });
    await moveCoins(tx, {
      userId,
      amount: coinsPerSignup,
      reason: 'signup_bonus',
      refId: signup.id,
      description: `Sign-up bonus from ${shortName(code.creator.user.name, code.creator.channelHandle)}`,
    });
    return 'credited';
  }

  /** After the profile verified a phone: tell the user when a waiting code paid out. */
  async afterPhoneVerified(
    userId: string,
    result: 'credited' | 'refused' | 'waiting' | null,
  ): Promise<void> {
    if (result !== 'credited' && result !== 'refused') return;
    const { coinsPerSignup } = await this.settings.get();
    await this.notifier.notify([
      result === 'credited'
        ? {
            userId,
            type: 'coins_update',
            title: `You got ${coinsPerSignup} coins`,
            body: 'Your phone is verified, so your creator-code bonus is in your Coins wallet.',
            link: '/profile/coins',
          }
        : {
            userId,
            type: 'coins_update',
            title: 'No creator-code bonus',
            body: 'This phone number already got a creator-code bonus on another account.',
            link: '/profile/coins',
          },
    ]);
  }

  /** GET /me/coins. */
  async coins(userId: string, q: HistoryQuery): Promise<CoinsPage> {
    const [user, rows, mine, s] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { coinBalance: true } }),
      this.prisma.coinTransaction.findMany({
        where: { userId, ...(q.cursor && { id: { lt: q.cursor } }) },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
      }),
      this.mine(userId),
      this.settings.get(),
    ]);
    const page = rows.slice(0, q.limit);
    return {
      balance: user.coinBalance,
      valuePaise: user.coinBalance * s.coinValuePaise,
      coinValuePaise: s.coinValuePaise,
      creatorBonusPending: mine.creatorBonusPending,
      history: page.map((t) => ({
        id: t.id,
        amount: t.amount,
        reason: t.reason,
        description: t.description,
        balanceAfter: t.balanceAfter,
        createdAt: t.createdAt.toISOString(),
      })),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** An active code of an active creator, by its normalised form. */
  private async findCode(input: string) {
    const key = normaliseCreatorCode(input);
    if (!/^[A-Z]{3,8}\d{2,3}[A-Z]$/.test(key)) return null;
    const code = await this.prisma.creatorCode.findUnique({
      where: { codeKey: key },
      include: {
        creator: {
          select: { status: true, channelHandle: true, user: { select: { name: true } } },
        },
      },
    });
    return code?.status === 'active' && code.creator.status === 'active' ? code : null;
  }

  private async assertNotLocked(userId: string): Promise<void> {
    const { count, retryAfter } = await this.rateLimit.peek(`code-wrong:${userId}`);
    if (count >= CODE_ENTRY_LIMIT.WRONG_PER_HOUR) {
      throw fail(
        ErrorCode.CODE_ENTRY_LOCKED,
        'Too many wrong codes. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfter },
      );
    }
  }

  private async countWrong(userId: string): Promise<void> {
    await this.rateLimit
      .consume(`code-wrong:${userId}`, CODE_ENTRY_LIMIT.WRONG_PER_HOUR + 1, 3600)
      .catch(() => undefined);
  }
}

function alreadyUsed(): AppError {
  return fail(
    ErrorCode.CODE_ALREADY_USED,
    'A creator code was already used for this account or phone number.',
    HttpStatus.CONFLICT,
  );
}

/** Signed up with phone OTP: the phone was verified with the account. */
function signedUpByPhone(u: {
  phone: string | null;
  phoneVerifiedAt: Date | null;
  createdAt: Date;
}) {
  return (
    !!u.phone &&
    !!u.phoneVerifiedAt &&
    u.phoneVerifiedAt.getTime() - u.createdAt.getTime() < 10 * 60_000
  );
}
