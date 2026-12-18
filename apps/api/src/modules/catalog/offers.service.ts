import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type couponInputSchema,
  ErrorCode,
  ITEM_LIMITS,
  OFFER_PHOTOS,
  type offerInputSchema,
  type OwnerOffer,
  type OwnerOfferList,
  ShopMediaKind,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { ShopMediaService } from '../shops/shop-media.service';
import { ownerOfferInclude, type OwnerOfferRow, toOwnerOffer } from './catalog.mapper';
import { PlanLimitService } from './plan-limit.service';

type OfferInput = z.output<typeof offerInputSchema>;
type CouponInput = z.output<typeof couponInputSchema>;
type Tx = Prisma.TransactionClient;

const DAY_MS = 86_400_000;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Offer not found.', HttpStatus.NOT_FOUND);
const stateInvalid = (status: string, message: string) =>
  new AppError(ErrorCode.OFFER_STATE_INVALID, message, HttpStatus.CONFLICT, { status });
const locked = (message: string) =>
  new AppError(ErrorCode.OFFER_LOCKED, message, HttpStatus.CONFLICT, { reason: 'coupon_claimed' });
const photoRequired = () =>
  new AppError(
    ErrorCode.OFFER_IMAGE_REQUIRED,
    `Add at least ${OFFER_PHOTOS.MIN} photo to the offer (up to ${OFFER_PHOTOS.MAX}).`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    { field: 'images' },
  );
const couponRequired = () =>
  new AppError(
    ErrorCode.COUPON_REQUIRED,
    'Set how many coupons to give before publishing this coupon.',
    HttpStatus.UNPROCESSABLE_ENTITY,
    { field: 'coupon' },
  );
const kindChanged = () =>
  new AppError(
    ErrorCode.VALIDATION_FAILED,
    "An offer can't become a coupon-only post, or the other way round.",
    HttpStatus.BAD_REQUEST,
    { issues: [{ path: 'kind', message: "The kind can't change" }] },
  );
const couponRemoved = () =>
  new AppError(
    ErrorCode.CONTENT_REMOVED,
    "Adsapp removed this coupon, so it can't be switched on again. Contact support if you think this is a mistake.",
    HttpStatus.CONFLICT,
  );

/**
 * Offers and their coupon (S-08, S-09). draft → active (publish) ↔ paused →
 * ended; `removed` is set by a manager, and a coupon a manager removed
 * (`Coupon.removedAt`) can't be switched on again. An active offer shows in
 * the feed only inside [validFrom, validTo] (auto-expiry) and while its shop
 * is live.
 * Once someone claims the coupon, the discount, terms, dates and coupon
 * expiry are locked; the coupon limit can only go up.
 * Every offer has 1 to 3 photos (S-08): create, every edit and publishing
 * refuse an offer without one (OFFER_IMAGE_REQUIRED). Photos can always
 * change, even once the coupon is locked.
 * A coupon-only post (`kind = coupon`, decided 10 Dec 2026) has no photos,
 * needs a package with coupons, takes a coupon slot and never an offer slot,
 * and is published only with its coupon on (COUPON_REQUIRED). Its kind never
 * changes.
 */
@Injectable()
export class OffersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limits: PlanLimitService,
    private readonly media: ShopMediaService,
    private readonly notifier: NotifierService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * One page (ITEM_LIMITS.PAGE_SIZE): drafts, live, scheduled and paused
   * offers first, then ended and removed ones (also those past their end
   * date); newest first inside each (audit LIM-15: never every offer ever made).
   */
  async list(shopId: string, page = 1): Promise<OwnerOfferList> {
    const size = ITEM_LIMITS.PAGE_SIZE;
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM offers WHERE shop_id = ${shopId}::uuid AND purged_at IS NULL
      ORDER BY (status IN ('ended', 'removed') OR valid_to <= now()), created_at DESC, id
      LIMIT ${size + 1} OFFSET ${(page - 1) * size}`;
    const pageIds = ids.slice(0, size).map((r) => r.id);
    const rows = await this.prisma.offer.findMany({
      where: { id: { in: pageIds } },
      include: ownerOfferInclude,
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const { offerPurgeDays } = await this.settings.get();
    return {
      offers: pageIds.flatMap((id) => {
        const row = byId.get(id);
        return row ? [toOwnerOffer(row, (k) => this.media.url(k), offerPurgeDays)] : [];
      }),
      page,
      hasMore: ids.length > size,
    };
  }

  /**
   * One offer of this shop, for the edit screen (so it never pages through
   * the whole list to find it). A purged post is NOT_FOUND, like every owner
   * action on it.
   */
  async get(shopId: string, id: string): Promise<OwnerOffer> {
    return this.view(await this.load(this.prisma, shopId, id));
  }

  /**
   * Saved as a draft; publish to show it. Needs a paid plan. A draft takes
   * none of the plan's live-offer slots: the limit is checked on publish.
   */
  async create(shopId: string, input: OfferInput): Promise<OwnerOffer> {
    await this.assertPhotos(shopId, input);
    await this.assertLength(input);
    const row = await this.prisma.$transaction(async (tx) => {
      if (input.kind === 'coupon') await this.limits.assertCouponsAllowed(tx, shopId);
      else await this.limits.assertOffersAllowed(tx, shopId);
      // Linking items is optional, and only for shops that take orders.
      if (input.itemIds.length > 0) await this.limits.assertItemsAllowed(tx, shopId);
      await assertShopItems(tx, shopId, input.itemIds);
      return tx.offer.create({
        data: {
          shopId,
          kind: input.kind,
          ...offerFields(input),
          items: { create: input.itemIds.map((itemId) => ({ itemId })) },
        },
        include: ownerOfferInclude,
      });
    });
    return this.view(row);
  }

  async replace(shopId: string, id: string, input: OfferInput): Promise<OwnerOffer> {
    await this.assertPhotos(shopId, input);
    const row = await this.prisma.$transaction(async (tx) => {
      await lockCoupon(tx, shopId, id);
      const current = await this.load(tx, shopId, id);
      if (current.kind !== input.kind) throw kindChanged();
      if (current.status === 'ended' || current.status === 'removed') {
        throw stateInvalid(current.status, 'This offer has ended and can no longer be edited.');
      }
      if (
        current.validFrom.getTime() !== input.validFrom.getTime() ||
        current.validTo.getTime() !== input.validTo.getTime()
      ) {
        await this.assertLength(input);
      }
      if (current.coupon?.lockedAt && termsChanged(current, input)) {
        throw locked(
          'Someone already claimed this coupon, so the discount, terms and dates can no longer change.',
        );
      }
      // An expired offer took no slot; new dates that bring it back to life
      // take one now, like publishing it would (audit H2).
      const now = new Date();
      if (
        current.kind === 'offer' &&
        current.status === 'active' &&
        current.validTo <= now &&
        input.validTo > now
      ) {
        await this.limits.assertCanAdd(tx, shopId, 'offer', { excludeId: id });
      }
      if (input.itemIds.length > 0) await this.limits.assertItemsAllowed(tx, shopId);
      await assertShopItems(tx, shopId, input.itemIds);
      await tx.offerItem.deleteMany({ where: { offerId: id } });
      // A coupon can't outlive its offer.
      if (current.coupon && current.coupon.expiresAt > input.validTo) {
        await tx.coupon.update({
          where: { id: current.coupon.id },
          data: { expiresAt: input.validTo },
        });
      }
      return tx.offer.update({
        where: { id },
        data: {
          ...offerFields(input),
          items: { create: input.itemIds.map((itemId) => ({ itemId })) },
        },
        include: ownerOfferInclude,
      });
    });
    return this.view(row);
  }

  /**
   * draft or paused → active, if the package has a live-offer slot free
   * (Package.maxOffers, admin-set per package). A coupon-only post needs its
   * coupon on and a coupon slot instead. The first publish sets publishedAt,
   * and followers are notified once (S-10) when the offer starts.
   */
  async publish(shopId: string, id: string): Promise<OwnerOffer> {
    const row = await this.prisma.$transaction(async (tx) => {
      const offer = await this.load(tx, shopId, id);
      if (offer.status !== 'draft' && offer.status !== 'paused') {
        throw stateInvalid(offer.status, 'Only a draft or paused offer can be published.');
      }
      if (offer.validTo <= new Date()) {
        throw stateInvalid(offer.status, 'This offer has already ended. Change its dates first.');
      }
      const coupon = offer.coupon;
      if (offer.kind === 'coupon') {
        if (!coupon?.isActive || coupon.removedAt || coupon.expiresAt <= new Date()) {
          throw couponRequired();
        }
      } else {
        // Drafts saved before photos were required may have none.
        if ((offer.images ?? []).length === 0) throw photoRequired();
        await this.limits.assertCanAdd(tx, shopId, 'offer');
      }
      if (coupon?.isActive && coupon.expiresAt > new Date()) {
        await this.limits.assertCanAdd(tx, shopId, 'coupon', { excludeId: coupon.id });
      }
      return tx.offer.update({
        where: { id },
        data: {
          status: 'active',
          statusReason: null,
          publishedAt: offer.publishedAt ?? new Date(),
        },
        include: ownerOfferInclude,
      });
    });
    if (!row.notifiedAt) await this.notifier.announceOffer(row.id, 'offer', row.validFrom);
    return this.view(row);
  }

  async pause(shopId: string, id: string): Promise<OwnerOffer> {
    return this.move(shopId, id, ['active'], 'paused', 'Only a published offer can be paused.');
  }

  /** Ends the offer for good. Coupons already claimed can still be redeemed until they expire. */
  async end(shopId: string, id: string): Promise<OwnerOffer> {
    return this.move(
      shopId,
      id,
      ['draft', 'active', 'paused'],
      'ended',
      'This offer has already ended.',
    );
  }

  /** Switches the coupon on, or changes it (S-09). */
  async setCoupon(shopId: string, offerId: string, input: CouponInput): Promise<OwnerOffer> {
    const row = await this.prisma.$transaction(async (tx) => {
      await lockCoupon(tx, shopId, offerId);
      const offer = await this.load(tx, shopId, offerId);
      if (offer.status === 'ended' || offer.status === 'removed') {
        throw stateInvalid(offer.status, 'This offer has ended.');
      }
      if (offer.coupon?.removedAt) throw couponRemoved();
      const expiresAt = input.expiresAt ?? offer.validTo;
      if (expiresAt > offer.validTo || expiresAt <= new Date()) {
        throw new AppError(
          ErrorCode.VALIDATION_FAILED,
          'The coupon must expire in the future and no later than the offer ends.',
          HttpStatus.BAD_REQUEST,
          { issues: [{ path: 'expiresAt', message: 'Must be before the offer ends' }] },
        );
      }

      const coupon = offer.coupon;
      if (coupon?.lockedAt) {
        if (
          input.totalLimit < coupon.totalLimit ||
          expiresAt.getTime() !== coupon.expiresAt.getTime()
        ) {
          throw locked(
            'Someone already claimed this coupon: you can only raise the limit, not lower it or change the expiry.',
          );
        }
      }
      // An expired coupon takes no slot, so bringing it back needs one (audit H3).
      if (!coupon?.isActive || coupon.expiresAt <= new Date()) {
        await this.limits.assertCanAdd(tx, shopId, 'coupon', { excludeId: coupon?.id });
      }
      if (coupon) {
        await tx.coupon.update({
          where: { id: coupon.id },
          data: { totalLimit: input.totalLimit, expiresAt, isActive: true },
        });
      } else {
        await tx.coupon.create({
          data: { offerId, shopId, totalLimit: input.totalLimit, expiresAt },
        });
      }
      return tx.offer.findUniqueOrThrow({ where: { id: offerId }, include: ownerOfferInclude });
    });
    // A coupon added to an offer followers already heard about is news too (S-10).
    if (row.status === 'active' && row.notifiedAt && !row.coupon?.notifiedAt) {
      await this.notifier.announceOffer(row.id, 'coupon');
    }
    return this.view(row);
  }

  /** Stops new claims. Coupons already claimed stay valid until they expire. */
  async disableCoupon(shopId: string, offerId: string): Promise<OwnerOffer> {
    const row = await this.prisma.$transaction(async (tx) => {
      const offer = await this.load(tx, shopId, offerId);
      if (offer.coupon) {
        await tx.coupon.update({ where: { id: offer.coupon.id }, data: { isActive: false } });
      }
      return tx.offer.findUniqueOrThrow({ where: { id: offerId }, include: ownerOfferInclude });
    });
    return this.view(row);
  }

  private async move(
    shopId: string,
    id: string,
    from: string[],
    to: 'paused' | 'ended',
    message: string,
  ): Promise<OwnerOffer> {
    const offer = await this.load(this.prisma, shopId, id);
    if (!from.includes(offer.status)) throw stateInvalid(offer.status, message);
    // Conditional, so a parallel change can't be overwritten.
    const { count } = await this.prisma.offer.updateMany({
      where: { id, shopId, status: offer.status },
      data: { status: to },
    });
    if (count === 0) throw stateInvalid(offer.status, 'The offer changed meanwhile. Reload it.');
    return this.view(
      await this.prisma.offer.findUniqueOrThrow({ where: { id }, include: ownerOfferInclude }),
    );
  }

  /**
   * An offer: 1 to 3 photos, each uploaded for this shop's offers (kind
   * `poster`). A coupon-only post: none (the input schema refuses photos).
   */
  private async assertPhotos(shopId: string, input: OfferInput): Promise<void> {
    if (input.kind === 'coupon') return;
    if (input.images.length < OFFER_PHOTOS.MIN) throw photoRequired();
    await this.media.assertKeys(shopId, ShopMediaKind.POSTER, input.images, 'images');
  }

  /**
   * A post runs at most the `offerMaxDays` setting (default 90) from its start
   * (decided 14 Dec 2026). Checked when the dates are set or changed, so older
   * posts keep their dates until edited.
   */
  private async assertLength(input: OfferInput): Promise<void> {
    const { offerMaxDays } = await this.settings.get();
    if (input.validTo.getTime() - input.validFrom.getTime() <= offerMaxDays * DAY_MS) return;
    throw new AppError(
      ErrorCode.VALIDATION_FAILED,
      `A post can run for at most ${offerMaxDays} days. Choose an earlier end date.`,
      HttpStatus.BAD_REQUEST,
      {
        issues: [{ path: 'validTo', message: `At most ${offerMaxDays} days after the start` }],
        maxDays: offerMaxDays,
      },
    );
  }

  /** A post the cleanup job already deleted (`purgedAt`) is not found: only Insights keeps it. */
  private async load(db: Tx | PrismaService, shopId: string, id: string): Promise<OwnerOfferRow> {
    const offer = await db.offer.findFirst({
      where: { id, shopId, purgedAt: null },
      include: ownerOfferInclude,
    });
    if (!offer) throw notFound();
    return offer;
  }

  private async view(row: OwnerOfferRow): Promise<OwnerOffer> {
    const { offerPurgeDays } = await this.settings.get();
    return toOwnerOffer(row, (k) => this.media.url(k), offerPurgeDays);
  }
}

function offerFields(i: OfferInput) {
  const usesValue = i.discountType === 'percent' || i.discountType === 'flat';
  const usesQty = i.discountType === 'buy_x_get_y';
  return {
    couponDesign: i.couponDesign,
    title: i.title,
    images: i.images,
    discountType: i.discountType,
    discountValue: usesValue ? (i.discountValue ?? null) : null,
    buyQty: usesQty ? (i.buyQty ?? null) : null,
    getQty: usesQty ? (i.getQty ?? null) : null,
    terms: i.terms ?? null,
    validFrom: i.validFrom,
    validTo: i.validTo,
  };
}

/**
 * Rule 5's "busy lock": locks the offer's coupon row (if it has one) until the
 * transaction ends, before the claim check reads `lockedAt`. A claim locks the
 * same row when it counts itself, so a claim and an edit at the same moment take
 * turns: the edit either sees the claim and refuses, or finishes before it.
 */
async function lockCoupon(tx: Tx, shopId: string, offerId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT id FROM coupons
    WHERE offer_id = ${offerId}::uuid AND shop_id = ${shopId}::uuid
    FOR UPDATE`;
}

/** Whether a change touches what a claimed coupon promised. */
function termsChanged(current: OwnerOfferRow, input: OfferInput): boolean {
  const next = offerFields(input);
  return (
    current.discountType !== next.discountType ||
    current.discountValue !== next.discountValue ||
    current.buyQty !== next.buyQty ||
    current.getQty !== next.getQty ||
    current.terms !== next.terms ||
    current.validFrom.getTime() !== next.validFrom.getTime() ||
    current.validTo.getTime() !== next.validTo.getTime()
  );
}

async function assertShopItems(tx: Tx, shopId: string, itemIds: string[]): Promise<void> {
  if (itemIds.length === 0) return;
  const unique = [...new Set(itemIds)];
  const found = await tx.item.count({ where: { shopId, id: { in: unique } } });
  if (found !== unique.length) {
    throw new AppError(
      ErrorCode.VALIDATION_FAILED,
      'Some of the linked items are not in your shop.',
      HttpStatus.BAD_REQUEST,
      { issues: [{ path: 'itemIds', message: 'Pick items from your shop' }] },
    );
  }
  itemIds.splice(0, itemIds.length, ...unique);
}
