import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { offerDeletesAt, offerState } from './catalog.mapper';
import { OffersService } from './offers.service';
import type { PlanLimitService } from './plan-limit.service';
import type { ShopMediaService } from '../shops/shop-media.service';
import type { NotifierService } from '../notifications/notifier.service';

const day = 86_400_000;
const now = Date.now();
const photo = 'shops/s1/poster/0195a1b2-0000-7000-8000-0000000000aa.jpg';
const input = {
  kind: 'offer' as 'offer' | 'coupon',
  couponDesign: 'classic' as 'classic' | 'festive' | 'paper' | 'gold' | 'neon',
  title: 'Diwali sale',
  images: [photo],
  discountType: 'percent' as const,
  discountValue: 20,
  terms: 'One per bill',
  validFrom: new Date(now - day),
  validTo: new Date(now + 10 * day),
  itemIds: [],
};

describe('OffersService (S-08, S-09)', () => {
  let offer: Record<string, unknown>;
  const db = {
    offer: {
      findFirst: jest.fn(() => Promise.resolve(offer)),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(offer)),
      create: jest.fn(),
      update: jest.fn(() => Promise.resolve(offer)),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    offerItem: { deleteMany: jest.fn() },
    coupon: { update: jest.fn(), create: jest.fn() },
    item: { count: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const limits = {
    assertCanAdd: jest.fn(),
    assertOffersAllowed: jest.fn(),
    assertCouponsAllowed: jest.fn(),
  };
  const notifier = { announceOffer: jest.fn() };
  let offerMaxDays = 90;
  const settings = {
    get: jest.fn(() => Promise.resolve({ offerMaxDays, offerPurgeDays: 7 })),
  } as unknown as SettingsService;
  const service = new OffersService(
    prisma as unknown as PrismaService,
    limits as unknown as PlanLimitService,
    {
      url: (k: string) => ({ key: k, url: k, sizes: { sm: k, md: k, lg: k } }),
      assertKeys: jest.fn(),
    } as unknown as ShopMediaService,
    notifier as unknown as NotifierService,
    settings,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const row = (extra: Record<string, unknown> = {}) => ({
    id: 'o1',
    shopId: 's1',
    ...input,
    discountValue: 20,
    buyQty: null,
    getQty: null,
    likeCount: 0,
    status: 'draft',
    statusReason: null,
    publishedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    items: [],
    coupon: null,
    ...extra,
  });
  const coupon = (extra: Record<string, unknown> = {}) => ({
    id: 'c1',
    totalLimit: 50,
    claimedCount: 3,
    redeemedCount: 0,
    expiresAt: input.validTo,
    isActive: true,
    lockedAt: new Date(),
    ...extra,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    offer = row();
    offerMaxDays = 90;
  });

  it("reads one offer of the caller's shop, never a purged post or another shop's", async () => {
    offer = row({ title: 'Onam sale' });
    await expect(service.get('s1', 'o1')).resolves.toMatchObject({ id: 'o1', title: 'Onam sale' });
    expect(db.offer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'o1', shopId: 's1', purgedAt: null } }),
    );
    offer = null as unknown as Record<string, unknown>;
    await expect(errorCode(service.get('s2', 'o1'))).resolves.toBe(ErrorCode.NOT_FOUND);
  });

  it('needs 1 to 3 photos on create and edit (S-08)', async () => {
    await expect(errorCode(service.create('s1', { ...input, images: [] }))).resolves.toBe(
      ErrorCode.OFFER_IMAGE_REQUIRED,
    );
    await expect(errorCode(service.replace('s1', 'o1', { ...input, images: [] }))).resolves.toBe(
      ErrorCode.OFFER_IMAGE_REQUIRED,
    );
    expect(db.offer.create).not.toHaveBeenCalled();
    expect(db.offer.update).not.toHaveBeenCalled();

    db.offer.create.mockResolvedValue(row());
    await service.create('s1', input);
    const [created] = db.offer.create.mock.calls[0] as unknown as [{ data: { images: string[] } }];
    expect(created.data.images).toEqual([photo]);
  });

  it('checks every photo was uploaded for this shop', async () => {
    const assertKeys = jest.fn((_s: string, _k: string, keys: string[]) =>
      keys.some((key) => key.includes('other-shop'))
        ? Promise.reject(new Error('MEDIA_INVALID'))
        : Promise.resolve(),
    );
    const strict = new OffersService(
      prisma as unknown as PrismaService,
      limits as unknown as PlanLimitService,
      { url: (k: string) => k, assertKeys } as unknown as ShopMediaService,
      notifier as unknown as NotifierService,
      settings,
    );
    await expect(
      strict.create('s1', { ...input, images: [photo, 'shops/other-shop/poster/x.jpg'] }),
    ).rejects.toThrow('MEDIA_INVALID');
    expect(assertKeys).toHaveBeenCalledWith(
      's1',
      'poster',
      [photo, 'shops/other-shop/poster/x.jpg'],
      'images',
    );
  });

  it("won't publish an old draft that has no photo", async () => {
    offer = row({ images: [] });
    await expect(errorCode(service.publish('s1', 'o1'))).resolves.toBe(
      ErrorCode.OFFER_IMAGE_REQUIRED,
    );
    expect(limits.assertCanAdd).not.toHaveBeenCalled();
  });

  it('shows the first photo as the cover, and the like count', async () => {
    db.offer.create.mockResolvedValue(row({ images: [photo, 'b.jpg'], likeCount: 4 }));
    const view = await service.create('s1', { ...input, images: [photo, 'b.jpg'] });
    expect(view.poster).toMatchObject({ key: photo, url: photo });
    expect(view.images.map((i) => i.key)).toEqual([photo, 'b.jpg']);
    expect(view.likeCount).toBe(4);
  });

  it('needs a paid plan to create an offer', async () => {
    limits.assertOffersAllowed.mockRejectedValueOnce(new Error('PLAN_LIMIT_REACHED'));
    await expect(service.create('s1', input)).rejects.toThrow('PLAN_LIMIT_REACHED');
    expect(db.offer.create).not.toHaveBeenCalled();
  });

  it('a draft takes no live-offer slot; publishing checks the limit', async () => {
    db.offer.create.mockResolvedValue(row());
    await service.create('s1', input);
    expect(limits.assertCanAdd).not.toHaveBeenCalled();

    limits.assertCanAdd.mockRejectedValueOnce(new Error('PLAN_LIMIT_REACHED'));
    await expect(service.publish('s1', 'o1')).rejects.toThrow('PLAN_LIMIT_REACHED');
    expect(limits.assertCanAdd).toHaveBeenCalledWith(db, 's1', 'offer');
    expect(db.offer.update).not.toHaveBeenCalled();
  });

  it('links items only for shops that take orders; free-item offers can use text instead', async () => {
    const assertItemsAllowed = jest.fn().mockRejectedValue(new Error('ITEMS_NEED_ORDERS'));
    Object.assign(limits, { assertItemsAllowed });
    await expect(
      service.create('s1', {
        ...input,
        discountType: 'percent',
        itemIds: ['0195a1b2-0000-7000-8000-000000000001'],
      }),
    ).rejects.toThrow('ITEMS_NEED_ORDERS');
    db.offer.create.mockResolvedValue(row({ discountType: 'free_item', discountValue: null }));
    await service.create('s1', {
      ...input,
      discountType: 'free_item',
      title: 'Free bangle box on ₹500',
    });
    expect(assertItemsAllowed).toHaveBeenCalledTimes(1);
    expect(db.offer.create).toHaveBeenCalledTimes(1);
  });

  it('locks the discount, terms and dates once a coupon is claimed', async () => {
    offer = row({ status: 'active', coupon: coupon() });
    await expect(
      errorCode(service.replace('s1', 'o1', { ...input, discountValue: 30 })),
    ).resolves.toBe(ErrorCode.OFFER_LOCKED);
    // Title and photo changes are still fine.
    await expect(
      service.replace('s1', 'o1', { ...input, title: 'New title', images: ['x.jpg', photo] }),
    ).resolves.toBeDefined();
  });

  it('locks the coupon (busy lock) before checking for claims, so a claim at the same moment waits', async () => {
    offer = row({ status: 'active', coupon: coupon() });
    await service.replace('s1', 'o1', { ...input, title: 'New title' });
    await service.setCoupon('s1', 'o1', { totalLimit: 100, expiresAt: input.validTo });
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    const [sql, ...values] = db.$queryRaw.mock.calls[0] as [string[], ...unknown[]];
    expect(sql.join('?')).toContain('FOR UPDATE');
    expect(values).toEqual(['o1', 's1']);
    const locks = db.$queryRaw.mock.invocationCallOrder;
    const reads = db.offer.findFirst.mock.invocationCallOrder;
    expect(locks[0]).toBeLessThan(reads[0]!);
    expect(locks[1]).toBeLessThan(reads[1]!);
  });

  it('after the first claim the coupon limit can only go up, and the expiry is fixed', async () => {
    offer = row({ status: 'active', coupon: coupon() });
    await expect(
      errorCode(service.setCoupon('s1', 'o1', { totalLimit: 10, expiresAt: input.validTo })),
    ).resolves.toBe(ErrorCode.OFFER_LOCKED);
    await expect(
      errorCode(
        service.setCoupon('s1', 'o1', { totalLimit: 100, expiresAt: new Date(now + 5 * day) }),
      ),
    ).resolves.toBe(ErrorCode.OFFER_LOCKED);
    await service.setCoupon('s1', 'o1', { totalLimit: 100, expiresAt: input.validTo });
    expect(db.coupon.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { totalLimit: 100, expiresAt: input.validTo, isActive: true },
    });
  });

  it('an expired live offer given new dates takes a live-offer slot again (H2)', async () => {
    offer = row({
      status: 'active',
      validFrom: new Date(now - 10 * day),
      validTo: new Date(now - day),
    });
    await service.replace('s1', 'o1', input);
    expect(limits.assertCanAdd).toHaveBeenCalledWith(db, 's1', 'offer', { excludeId: 'o1' });
    limits.assertCanAdd.mockClear();
    offer = row({ status: 'active' });
    await service.replace('s1', 'o1', { ...input, title: 'New title' });
    expect(limits.assertCanAdd).not.toHaveBeenCalled();
  });

  it('an expired coupon switched on again takes a coupon slot (H3)', async () => {
    offer = row({
      status: 'active',
      coupon: coupon({ lockedAt: null, expiresAt: new Date(now - day) }),
    });
    await service.setCoupon('s1', 'o1', { totalLimit: 20, expiresAt: input.validTo });
    expect(limits.assertCanAdd).toHaveBeenCalledWith(db, 's1', 'coupon', { excludeId: 'c1' });
  });

  it('checks the coupon plan limit when switching a coupon on', async () => {
    await service.setCoupon('s1', 'o1', { totalLimit: 20 });
    expect(limits.assertCanAdd).toHaveBeenCalledWith(db, 's1', 'coupon', { excludeId: undefined });
    expect(db.coupon.create).toHaveBeenCalledWith({
      data: { offerId: 'o1', shopId: 's1', totalLimit: 20, expiresAt: input.validTo },
    });
  });

  it("can't switch on a coupon a manager removed (A-11)", async () => {
    offer = row({
      status: 'active',
      coupon: coupon({ isActive: false, lockedAt: null, removedAt: new Date() }),
    });
    await expect(errorCode(service.setCoupon('s1', 'o1', { totalLimit: 20 }))).resolves.toBe(
      ErrorCode.CONTENT_REMOVED,
    );
    expect(db.coupon.update).not.toHaveBeenCalled();
    expect(db.coupon.create).not.toHaveBeenCalled();
  });

  it('refuses a coupon that outlives its offer', async () => {
    await expect(
      errorCode(
        service.setCoupon('s1', 'o1', { totalLimit: 5, expiresAt: new Date(now + 20 * day) }),
      ),
    ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
  });

  it('moves draft → active → paused → ended, and nothing after ended', async () => {
    await service.publish('s1', 'o1');
    expect(db.offer.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'active', statusReason: null, publishedAt: expect.any(Date) as unknown },
      }),
    );
    // Followers hear about it once, when it starts (S-10).
    expect(notifier.announceOffer).toHaveBeenCalledWith('o1', 'offer', input.validFrom);
    offer = row({ status: 'ended' });
    await expect(errorCode(service.publish('s1', 'o1'))).resolves.toBe(
      ErrorCode.OFFER_STATE_INVALID,
    );
    await expect(errorCode(service.pause('s1', 'o1'))).resolves.toBe(ErrorCode.OFFER_STATE_INVALID);
    await expect(errorCode(service.replace('s1', 'o1', input))).resolves.toBe(
      ErrorCode.OFFER_STATE_INVALID,
    );
  });

  describe('coupon-only posts (decided 10 Dec 2026)', () => {
    const couponInput = { ...input, kind: 'coupon' as const, images: [] };

    it('saves without photos and needs a package with coupons, not offers', async () => {
      db.offer.create.mockResolvedValue(row({ kind: 'coupon', images: [] }));
      const view = await service.create('s1', couponInput);
      expect(view.kind).toBe('coupon');
      expect(view.poster).toBeNull();
      expect(limits.assertCouponsAllowed).toHaveBeenCalledWith(db, 's1');
      expect(limits.assertOffersAllowed).not.toHaveBeenCalled();
      const [created] = db.offer.create.mock.calls[0] as unknown as [
        { data: { kind: string; images: string[] } },
      ];
      expect(created.data).toMatchObject({ kind: 'coupon', images: [] });
    });

    it('keeps the picked design, and it can change even after a claim (cosmetic)', async () => {
      db.offer.create.mockResolvedValue(row({ kind: 'coupon', images: [], couponDesign: 'gold' }));
      const view = await service.create('s1', { ...couponInput, couponDesign: 'gold' });
      expect(view.couponDesign).toBe('gold');
      const [created] = db.offer.create.mock.calls[0] as unknown as [
        { data: { couponDesign: string } },
      ];
      expect(created.data.couponDesign).toBe('gold');

      offer = row({ kind: 'coupon', images: [], status: 'active', coupon: coupon() });
      await service.replace('s1', 'o1', { ...couponInput, couponDesign: 'neon' });
      expect(db.offer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ couponDesign: 'neon' }) as unknown,
        }),
      );
    });

    it("can't change kind on edit", async () => {
      offer = row({ kind: 'coupon', images: [] });
      await expect(errorCode(service.replace('s1', 'o1', input))).resolves.toBe(
        ErrorCode.VALIDATION_FAILED,
      );
      expect(db.offer.update).not.toHaveBeenCalled();
    });

    it("isn't published without its coupon switched on (COUPON_REQUIRED)", async () => {
      offer = row({ kind: 'coupon', images: [] });
      await expect(errorCode(service.publish('s1', 'o1'))).resolves.toBe(ErrorCode.COUPON_REQUIRED);
      offer = row({ kind: 'coupon', images: [], coupon: coupon({ isActive: false }) });
      await expect(errorCode(service.publish('s1', 'o1'))).resolves.toBe(ErrorCode.COUPON_REQUIRED);
      expect(db.offer.update).not.toHaveBeenCalled();
    });

    it('takes a coupon slot only, never an offer slot, and followers hear about it', async () => {
      offer = row({ kind: 'coupon', images: [], coupon: coupon({ lockedAt: null }) });
      await service.publish('s1', 'o1');
      expect(limits.assertCanAdd).toHaveBeenCalledTimes(1);
      expect(limits.assertCanAdd).toHaveBeenCalledWith(db, 's1', 'coupon', { excludeId: 'c1' });
      expect(notifier.announceOffer).toHaveBeenCalledWith('o1', 'offer', input.validFrom);
    });
  });

  it('a post runs at most offerMaxDays from its start; older dates stay until changed (14 Dec 2026)', async () => {
    const long = { ...input, validTo: new Date(input.validFrom.getTime() + 91 * day) };
    const err = await service.create('s1', long).catch((e: AppError) => e);
    expect(err).toMatchObject({ code: ErrorCode.VALIDATION_FAILED, details: { maxDays: 90 } });
    expect(db.offer.create).not.toHaveBeenCalled();
    await expect(errorCode(service.replace('s1', 'o1', long))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    // An older post already that long can still be edited if its dates don't change.
    offer = row({ validTo: long.validTo });
    db.offer.update.mockResolvedValueOnce(offer);
    await expect(
      service.replace('s1', 'o1', { ...long, title: 'New title' }),
    ).resolves.toBeTruthy();
    // The admin setting decides.
    offerMaxDays = 120;
    db.offer.create.mockResolvedValue(row());
    await expect(service.create('s1', long)).resolves.toBeTruthy();
  });

  it('a cleaned-up post is gone for the owner: only Insights keeps it', async () => {
    await service.publish('s1', 'o1').catch(() => undefined);
    expect(db.offer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'o1', shopId: 's1', purgedAt: null } }),
    );
  });

  it('tells the owner when an ended post is deleted: offerPurgeDays after it ended and was last changed', () => {
    const updatedAt = new Date(now - 3 * day);
    const live = { status: 'active', validTo: new Date(now + day), updatedAt };
    expect(offerDeletesAt(live, 7, new Date(now))).toBeNull();
    const expired = { ...live, validTo: new Date(now - day) };
    expect(offerDeletesAt(expired, 7, new Date(now))).toEqual(new Date(now + 6 * day));
    const ended = { ...live, status: 'ended' };
    expect(offerDeletesAt(ended, 7, new Date(now))).toEqual(new Date(now + 4 * day));
  });

  it("can't touch another shop's offer", async () => {
    offer = null as unknown as Record<string, unknown>;
    await expect(errorCode(service.publish('s1', 'o9'))).resolves.toBe(ErrorCode.NOT_FOUND);
  });

  it('shows scheduled, live and expired from the dates (auto-expiry)', () => {
    const o = {
      status: 'active',
      validFrom: new Date(now + day),
      validTo: new Date(now + 2 * day),
    };
    expect(offerState(o)).toBe('scheduled');
    expect(offerState({ ...o, validFrom: new Date(now - day) })).toBe('live');
    expect(
      offerState({ ...o, validFrom: new Date(now - 2 * day), validTo: new Date(now - day) }),
    ).toBe('expired');
  });
});
