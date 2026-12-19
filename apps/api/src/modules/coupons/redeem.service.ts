import { HttpStatus, Injectable } from '@nestjs/common';
import {
  COUPON_CODE_LENGTH,
  discountLabel,
  ErrorCode,
  indiaDate,
  indiaDayStart,
  normalizeCouponCode,
  type RecentRedemptions,
  type RedeemPreview,
  type Redemption,
} from '@adsapp/shared';
import { AppError, rateLimited } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { EventsService } from '../analytics/events.service';
import { claimStatus } from './claims.service';

const offerSelect = {
  id: true,
  title: true,
  discountType: true,
  discountValue: true,
  buyQty: true,
  getQty: true,
  terms: true,
} as const;

const claimInclude = {
  user: { select: { name: true } },
  redeemedBy: { select: { name: true } },
  coupon: { select: { offer: { select: offerSelect } } },
} satisfies Prisma.CouponClaimInclude;

type ClaimRow = Prisma.CouponClaimGetPayload<{ include: typeof claimInclude }>;

/**
 * Wrong codes a shop may look up per 15 minutes (preview and redeem together).
 * Right codes never count, so a busy counter is never slowed; only guessing is.
 */
const MISS_LIMIT = { limit: 20, windowSeconds: 900 };

const notYours = () =>
  new AppError(
    ErrorCode.NOT_YOUR_COUPON,
    "This code isn't a coupon from your shop.",
    HttpStatus.NOT_FOUND,
  );

/**
 * The shop's Redeem space (S-13): scan the QR or type the code, see the offer,
 * the customer's first name and validity, then confirm with one tap. Redeem is
 * one conditional UPDATE (rule 5), so a second scan, on any device, fails
 * with ALREADY_REDEEMED.
 */
@Injectable()
export class RedeemService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async preview(shopId: string, code: string): Promise<RedeemPreview> {
    const claim = await this.lookup(shopId, code);
    const offer = claim.coupon.offer;
    return {
      claimId: claim.id,
      code: claim.code,
      status: claimStatus(claim),
      customerFirstName: firstName(claim.user.name),
      offer: {
        id: offer.id,
        title: offer.title,
        discountLabel: discountLabel(offer),
        terms: offer.terms,
      },
      expiresAt: claim.expiresAt.toISOString(),
      redeemedAt: claim.redeemedAt?.toISOString() ?? null,
    };
  }

  async redeem(shopId: string, actorId: string, code: string): Promise<Redemption> {
    const claim = await this.lookup(shopId, code);

    const now = new Date();
    const redeemed = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.couponClaim.updateMany({
        where: { id: claim.id, shopId, status: 'issued', expiresAt: { gt: now } },
        data: { status: 'redeemed', redeemedAt: now, redeemedById: actorId },
      });
      if (count === 0) return false;
      await tx.coupon.update({
        where: { id: claim.couponId },
        data: { redeemedCount: { increment: 1 } },
      });
      return true;
    });

    if (!redeemed) {
      const current = await this.prisma.couponClaim.findUniqueOrThrow({
        where: { id: claim.id },
        select: { status: true, redeemedAt: true },
      });
      if (current.status === 'redeemed') {
        throw new AppError(
          ErrorCode.ALREADY_REDEEMED,
          'This coupon was already redeemed.',
          HttpStatus.CONFLICT,
          { redeemedAt: current.redeemedAt?.toISOString() ?? null },
        );
      }
      throw new AppError(ErrorCode.COUPON_EXPIRED, 'This coupon has expired.', HttpStatus.CONFLICT);
    }

    const row = await this.prisma.couponClaim.findUniqueOrThrow({
      where: { id: claim.id },
      include: claimInclude,
    });
    await this.events.record({
      shopId,
      type: 'redeem',
      actorKey: row.userId,
      refId: row.coupon.offer.id,
      at: now,
    });
    return toRedemption(row);
  }

  /**
   * The last 20 redemptions at this shop, and how many there were today
   * (India day; the dashboard's "Coupons redeemed today", which counting the
   * 20 listed rows capped at 20).
   */
  async recent(shopId: string): Promise<RecentRedemptions> {
    const [rows, todayCount] = await Promise.all([
      this.prisma.couponClaim.findMany({
        where: { shopId, status: 'redeemed' },
        orderBy: { redeemedAt: 'desc' },
        take: 20,
        include: claimInclude,
      }),
      this.prisma.couponClaim.count({
        where: { shopId, status: 'redeemed', redeemedAt: { gte: indiaDayStart(indiaDate()) } },
      }),
    ]);
    return { redemptions: rows.map(toRedemption), todayCount };
  }

  /**
   * This shop's claim for a typed code or scanned QR. A code that isn't one
   * of the shop's counts as a miss; past MISS_LIMIT the shop waits (429).
   */
  private async lookup(shopId: string, code: string): Promise<ClaimRow> {
    const key = `redeem-miss:${shopId}`;
    const { count, retryAfter } = await this.rateLimit.peek(key);
    if (count >= MISS_LIMIT.limit) {
      throw rateLimited(retryAfter, 'Too many wrong codes. Wait a few minutes, then try again.');
    }
    const claim = await this.find(code);
    if (!claim || claim.shopId !== shopId) {
      await this.rateLimit.hit(key, MISS_LIMIT.limit, MISS_LIMIT.windowSeconds);
      throw notYours();
    }
    return claim;
  }

  /** An 8-character short code, or the longer QR token. */
  private find(input: string): Promise<ClaimRow | null> {
    const normalized = normalizeCouponCode(input);
    const where =
      normalized.length === COUPON_CODE_LENGTH ? { code: normalized } : { qrToken: input.trim() };
    return this.prisma.couponClaim.findUnique({ where, include: claimInclude });
  }
}

function firstName(name: string | null): string | null {
  return name?.trim().split(/\s+/)[0] || null;
}

function toRedemption(row: ClaimRow): Redemption {
  const offer = row.coupon.offer;
  return {
    claimId: row.id,
    code: row.code,
    customerFirstName: firstName(row.user.name),
    offerTitle: offer.title,
    discountLabel: discountLabel(offer),
    redeemedAt: (row.redeemedAt ?? new Date()).toISOString(),
    redeemedBy: row.redeemedBy?.name ?? null,
  };
}
