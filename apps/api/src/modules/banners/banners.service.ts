import { HttpStatus, Injectable } from '@nestjs/common';
import {
  BANNER_EDITABLE_STATUSES,
  bannerLimitFor,
  type bannerInputSchema,
  ErrorCode,
  type OwnerBanner,
  type OwnerBannerList,
  ShopMediaKind,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { shopPackage } from '../billing/shop-package';
import { bannerSlotsWhere, PlanLimitService } from '../catalog/plan-limit.service';
import { shopSuspended } from '../shops/shop-errors';
import { ShopMediaService } from '../shops/shop-media.service';
import {
  bannerFieldInvalid,
  bannerNotFound,
  bannerStateInvalid,
  ownerBannerSelect,
  toOwnerBanner,
} from './banner.mapper';

type Input = z.output<typeof bannerInputSchema>;
type Tx = Prisma.TransactionClient;

const isEditable = (b: { status: string; endsAt: Date }, now: Date) =>
  (BANNER_EDITABLE_STATUSES as readonly string[]).includes(b.status) && b.endsAt > now;

/** The shop's list shows at most this many, newest first. */
const LIST_LIMIT = 100;

/**
 * Area banners from the shop's side (U-04, S-05), owner only. Only a Premium
 * package has banners, at most its `maxBanners` in use at a time
 * (`PlanLimitService`, resource `banner`). A banner is a 1600 × 600 image
 * shown at the top of the feed near the shop (within `bannerReachKm` of its
 * pin), optionally opening one of
 * the shop's offers, for up to 30 days. Every new or edited banner waits for
 * a manager (`BannerReviewService`); editing an approved one sends it back to
 * review. The owner can end a banner at any time; nothing is deleted.
 */
@Injectable()
export class BannersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: PlanLimitService,
    private readonly media: ShopMediaService,
  ) {}

  async list(shopId: string): Promise<OwnerBannerList> {
    const [rows, used, pkg] = await Promise.all([
      this.prisma.banner.findMany({
        where: { shopId },
        orderBy: { createdAt: 'desc' },
        take: LIST_LIMIT,
        select: ownerBannerSelect,
      }),
      this.prisma.banner.count({ where: bannerSlotsWhere(shopId) }),
      shopPackage(this.prisma, shopId),
    ]);
    const now = new Date();
    return {
      banners: rows.map((r) => toOwnerBanner(r, this.url, now)),
      usage: { used, limit: bannerLimitFor(pkg.planCode, pkg.maxBanners) },
    };
  }

  async create(shopId: string, input: Input): Promise<OwnerBanner> {
    await this.assertShopCanAdvertise(shopId);
    await this.media.assertKeys(shopId, ShopMediaKind.AREA_BANNER, [input.image], 'image');
    const row = await this.prisma.$transaction(async (tx) => {
      await this.limits.assertCanAdd(tx, shopId, 'banner');
      await this.assertOffer(tx, shopId, input);
      return tx.banner.create({
        data: {
          shopId,
          image: input.image,
          offerId: input.offerId ?? null,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          // No review (decided 18 Dec 2026): it shows from its start; managers can still pause or remove it.
          status: 'active',
        },
        select: ownerBannerSelect,
      });
    });
    return toOwnerBanner(row, this.url);
  }

  /** Saves the change; it shows at once, no review (BANNER_STATE_INVALID once paused, removed or ended). */
  async update(shopId: string, id: string, input: Input): Promise<OwnerBanner> {
    await this.assertShopCanAdvertise(shopId);
    await this.media.assertKeys(shopId, ShopMediaKind.AREA_BANNER, [input.image], 'image');
    const row = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const current = await tx.banner.findFirst({
        where: { id, shopId },
        select: { status: true, endsAt: true },
      });
      if (!current || !isEditable(current, now)) await this.refuseEdit(tx, shopId, id, now);
      // A rejected banner takes a slot again; a downgraded shop can't edit its way back in.
      await this.limits.assertCanAdd(tx, shopId, 'banner', { excludeId: id });
      await this.assertOffer(tx, shopId, input);
      const { count } = await tx.banner.updateMany({
        where: {
          id,
          shopId,
          status: { in: [...BANNER_EDITABLE_STATUSES] },
          endsAt: { gt: now },
        },
        data: {
          image: input.image,
          offerId: input.offerId ?? null,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          // A banner made before 18 Dec 2026 that was waiting or rejected goes live too.
          status: 'active',
          statusReason: null,
          reviewedAt: null,
          reviewedById: null,
        },
      });
      if (count === 0) await this.refuseEdit(tx, shopId, id, now);
      return tx.banner.findUniqueOrThrow({ where: { id }, select: ownerBannerSelect });
    });
    return toOwnerBanner(row, this.url);
  }

  /** Stops showing the banner now and frees its slot. Ending an ended banner changes nothing. */
  async end(shopId: string, id: string): Promise<OwnerBanner> {
    const now = new Date();
    const banner = await this.prisma.banner.findFirst({
      where: { id, shopId },
      select: { status: true, startsAt: true, endsAt: true },
    });
    if (!banner) throw bannerNotFound();
    if (banner.status === 'removed') {
      throw bannerStateInvalid('removed', 'Adsapp removed this banner; it has already ended.');
    }
    if (banner.endsAt > now) {
      await this.prisma.banner.updateMany({
        where: { id, shopId, status: { not: 'removed' }, endsAt: { gt: now } },
        data: { endsAt: now, ...(banner.startsAt > now && { startsAt: now }) },
      });
    }
    const row = await this.prisma.banner.findUniqueOrThrow({
      where: { id },
      select: ownerBannerSelect,
    });
    return toOwnerBanner(row, this.url);
  }

  private readonly url = (key: string) => this.media.url(key);

  /**
   * The banner shows around the shop's pin (`bannerReachKm`), so the shop
   * needs its location. A suspended shop can't add or edit banners.
   */
  private async assertShopCanAdvertise(shopId: string): Promise<void> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      // The pincode is saved only together with the pin.
      select: { status: true, pincode: true },
    });
    if (shop.status === 'suspended') throw shopSuspended();
    if (!shop.pincode) {
      throw new AppError(
        ErrorCode.CONFLICT,
        "Set your shop's location before adding a banner.",
        HttpStatus.CONFLICT,
      );
    }
  }

  /** The end must be ahead; a linked offer must be the shop's, still running, and outlast the banner. */
  private async assertOffer(tx: Tx, shopId: string, input: Input): Promise<void> {
    if (input.endsAt <= new Date()) {
      throw bannerFieldInvalid('endsAt', 'The end must be in the future.');
    }
    if (!input.offerId) return;
    const offer = await tx.offer.findFirst({
      where: { id: input.offerId, shopId },
      select: { status: true, validTo: true },
    });
    if (!offer || offer.status === 'ended' || offer.status === 'removed') {
      throw bannerFieldInvalid('offerId', 'Pick one of your current offers.');
    }
    if (input.endsAt > offer.validTo) {
      throw bannerFieldInvalid('endsAt', 'The banner must end by the end of its offer.');
    }
  }

  private async refuseEdit(tx: Tx, shopId: string, id: string, now: Date): Promise<never> {
    const banner = await tx.banner.findFirst({
      where: { id, shopId },
      select: { status: true, endsAt: true },
    });
    if (!banner) throw bannerNotFound();
    if (banner.endsAt <= now) throw bannerStateInvalid('ended', 'This banner has ended.');
    throw bannerStateInvalid(
      banner.status,
      banner.status === 'paused'
        ? 'Adsapp paused this banner. Contact support to change it.'
        : 'Adsapp removed this banner; it can’t be changed.',
    );
  }
}
