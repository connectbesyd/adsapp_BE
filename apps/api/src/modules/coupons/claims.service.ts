import { randomBytes, randomInt } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type ClaimStatus,
  COUPON_CODE_ALPHABET,
  COUPON_CODE_LENGTH,
  discountLabel,
  ErrorCode,
  isOpenAt,
  shopTimingsSchema,
  type Wallet,
  type WalletCoupon,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { EventsService } from '../analytics/events.service';
import { hasVerifiedPhone, phoneNotVerified } from '../auth/verified-phone';
import { phoneHash } from '../coins/coin-ledger';

/** Claims per user per hour: stops scripted hoarding. */
const CLAIM_LIMIT = { limit: 30, windowSeconds: 3600 };

const walletInclude = {
  coupon: {
    select: {
      offer: {
        select: {
          id: true,
          kind: true,
          couponDesign: true,
          title: true,
          discountType: true,
          discountValue: true,
          buyQty: true,
          getQty: true,
          terms: true,
          images: true,
        },
      },
    },
  },
  shop: {
    select: {
      id: true,
      slug: true,
      name: true,
      logo: true,
      addressLine: true,
      timings: true,
      whatsapp: true,
    },
  },
} satisfies Prisma.CouponClaimInclude;

type WalletRow = Prisma.CouponClaimGetPayload<{ include: typeof walletInclude }>;

const alreadyClaimed = () =>
  new AppError(ErrorCode.ALREADY_CLAIMED, 'You already have this coupon.', HttpStatus.CONFLICT);
const unavailable = () =>
  new AppError(
    ErrorCode.COUPON_UNAVAILABLE,
    "This coupon isn't available right now.",
    HttpStatus.CONFLICT,
  );

/**
 * Claiming a coupon (U-14) and the wallet (U-15). One claim per user per
 * coupon (unique key); the count goes up with one conditional UPDATE that
 * fails at the limit or after expiry (rule 5), and the first claim locks the
 * offer's terms.
 */
@Injectable()
export class ClaimsService {
  private readonly phoneSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly storage: StorageService,
    private readonly events: EventsService,
    config: ConfigService<Env, true>,
  ) {
    this.phoneSecret = config.get('PHONE_HASH_SECRET', { infer: true });
  }

  async claim(userId: string, couponId: string): Promise<WalletCoupon> {
    // A verified phone per claimer (19 Dec 2026): email and Google accounts
    // are cheap to make, so without it a script could empty a shop's coupons.
    const claimer = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { phone: true, phoneVerifiedAt: true },
    });
    if (!claimer || !hasVerifiedPhone(claimer)) throw phoneNotVerified();
    // One claim per phone too, so a deleted and re-made account can't claim again.
    const claimerPhone = phoneHash(this.phoneSecret, claimer.phone!);
    await this.rateLimit.consume(
      `claim:${userId}`,
      CLAIM_LIMIT.limit,
      CLAIM_LIMIT.windowSeconds,
      'Too many coupons claimed. Try again later.',
    );
    const now = new Date();
    try {
      const claimId = await this.prisma.$transaction(async (tx) => {
        const coupon = await tx.coupon.findUnique({
          where: { id: couponId },
          select: {
            shopId: true,
            isActive: true,
            expiresAt: true,
            offer: { select: { status: true, validFrom: true, validTo: true } },
            shop: {
              select: {
                status: true,
                ownerId: true,
                staff: { where: { userId }, select: { id: true } },
              },
            },
          },
        });
        if (
          !coupon ||
          !coupon.isActive ||
          coupon.expiresAt <= now ||
          coupon.offer.status !== 'active' ||
          coupon.offer.validFrom > now ||
          coupon.offer.validTo <= now ||
          coupon.shop.status !== 'live'
        ) {
          throw unavailable();
        }
        if (coupon.shop.ownerId === userId || coupon.shop.staff.length > 0) {
          throw new AppError(
            ErrorCode.OWN_SHOP_COUPON,
            "You can't claim your own shop's coupon.",
            HttpStatus.FORBIDDEN,
          );
        }
        const existing = await tx.couponClaim.findFirst({
          where: { couponId, OR: [{ userId }, { phoneHash: claimerPhone }] },
          select: { id: true },
        });
        if (existing) throw alreadyClaimed();

        // Rule 5: one conditional UPDATE; zero rows = sold out (or expired meanwhile).
        const updated = await tx.$executeRaw`
          UPDATE coupons
          SET claimed_count = claimed_count + 1,
              locked_at = COALESCE(locked_at, now()),
              updated_at = now()
          WHERE id = ${couponId}::uuid AND is_active
            AND claimed_count < total_limit AND expires_at > now()`;
        if (updated === 0) {
          throw new AppError(
            ErrorCode.COUPON_SOLD_OUT,
            'All these coupons have been claimed.',
            HttpStatus.CONFLICT,
          );
        }

        const claim = await tx.couponClaim.create({
          data: {
            couponId,
            userId,
            shopId: coupon.shopId,
            code: await uniqueCode(tx),
            qrToken: randomBytes(24).toString('base64url'),
            phoneHash: claimerPhone,
            expiresAt: coupon.expiresAt,
          },
          select: { id: true },
        });
        return claim.id;
      });
      const row = await this.prisma.couponClaim.findUniqueOrThrow({
        where: { id: claimId },
        include: walletInclude,
      });
      await this.events.record({
        shopId: row.shop.id,
        type: 'claim',
        actorKey: userId,
        refId: row.coupon.offer.id,
      });
      return this.toWallet(row, await this.locations([claimId]));
    } catch (error) {
      // A parallel claim by the same user or phone won; the transaction (and the count) rolled back.
      if (isUniqueViolation(error)) throw alreadyClaimed();
      throw error;
    }
  }

  async wallet(userId: string, status: ClaimStatus): Promise<Wallet> {
    const now = new Date();
    const where: Prisma.CouponClaimWhereInput =
      status === 'active'
        ? { userId, status: 'issued', expiresAt: { gt: now } }
        : status === 'redeemed'
          ? { userId, status: 'redeemed' }
          : { userId, OR: [{ status: 'expired' }, { status: 'issued', expiresAt: { lte: now } }] };
    const rows = await this.prisma.couponClaim.findMany({
      where,
      orderBy: status === 'active' ? { expiresAt: 'asc' } : { createdAt: 'desc' },
      take: 100,
      include: walletInclude,
    });
    const locations = await this.locations(rows.map((r) => r.id));
    return { coupons: rows.map((r) => this.toWallet(r, locations, now)) };
  }

  /** Shop pins for these claims, by shop id. */
  private async locations(claimIds: string[]): Promise<Map<string, { lat: number; lng: number }>> {
    if (claimIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; lat: number; lng: number }[]>`
      SELECT DISTINCT s.id, ST_Y(s.location::geometry) AS lat, ST_X(s.location::geometry) AS lng
      FROM coupon_claims c JOIN shops s ON s.id = c.shop_id
      WHERE c.id = ANY(${claimIds}::uuid[]) AND s.location IS NOT NULL`;
    return new Map(rows.map((r) => [r.id, { lat: r.lat, lng: r.lng }]));
  }

  private toWallet(
    row: WalletRow,
    locations: Map<string, { lat: number; lng: number }>,
    now = new Date(),
  ): WalletCoupon {
    const offer = row.coupon.offer;
    const timings = shopTimingsSchema.safeParse(row.shop.timings);
    const url = (k: string | null) => (k ? this.storage.media(k) : null);
    return {
      claimId: row.id,
      code: row.code,
      qrToken: row.qrToken,
      status: claimStatus(row, now),
      claimedAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      redeemedAt: row.redeemedAt?.toISOString() ?? null,
      offer: {
        id: offer.id,
        kind: offer.kind,
        couponDesign: offer.couponDesign,
        title: offer.title,
        discountLabel: discountLabel(offer),
        terms: offer.terms,
        poster: url(offer.images?.[0] ?? null),
      },
      shop: {
        id: row.shop.id,
        slug: row.shop.slug,
        name: row.shop.name,
        logo: url(row.shop.logo),
        addressLine: row.shop.addressLine,
        location: locations.get(row.shop.id) ?? null,
        timings: timings.success ? timings.data : null,
        isOpenNow: isOpenAt(timings.success ? timings.data : null, now),
        whatsapp: row.shop.whatsapp,
      },
    };
  }
}

export function claimStatus(
  claim: { status: string; expiresAt: Date },
  now = new Date(),
): ClaimStatus {
  if (claim.status === 'redeemed') return 'redeemed';
  if (claim.status === 'expired' || claim.expiresAt <= now) return 'expired';
  return 'active';
}

/** 8 characters from an alphabet that is easy to read out (≈ 8.5 × 10¹¹ codes). */
export function generateCouponCode(): string {
  let code = '';
  for (let i = 0; i < COUPON_CODE_LENGTH; i++) {
    code += COUPON_CODE_ALPHABET[randomInt(COUPON_CODE_ALPHABET.length)];
  }
  return code;
}

async function uniqueCode(tx: Prisma.TransactionClient): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = generateCouponCode();
    const taken = await tx.couponClaim.findUnique({ where: { code }, select: { id: true } });
    if (!taken) return code;
  }
  throw new Error('Could not generate a unique coupon code');
}
