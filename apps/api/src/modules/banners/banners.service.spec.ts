import {
  bannerActionSchema,
  bannerInputSchema,
  bannerState,
  ErrorCode,
  ShopMediaKind,
} from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { shopWithPackage } from '../../testing/package-row';
import type { PlanLimitService } from '../catalog/plan-limit.service';
import type { ShopMediaService } from '../shops/shop-media.service';
import { BannersService } from './banners.service';

const day = 86_400_000;
const image = 'shops/s1/area_banner/0195a1b2-0000-7000-8000-0000000000aa.jpg';

describe('banner rules (shared)', () => {
  const now = new Date();
  const at = (d: number) => new Date(now.getTime() + d * day);

  it('derives scheduled and ended from the dates', () => {
    expect(bannerState({ status: 'active', startsAt: at(1), endsAt: at(5) }, now)).toBe(
      'scheduled',
    );
    expect(bannerState({ status: 'active', startsAt: at(-1), endsAt: at(5) }, now)).toBe('active');
    expect(bannerState({ status: 'pending_review', startsAt: at(-5), endsAt: at(-1) }, now)).toBe(
      'ended',
    );
    expect(bannerState({ status: 'removed', startsAt: at(-5), endsAt: at(-1) }, now)).toBe(
      'removed',
    );
  });

  it('runs at most 30 days and ends after it starts', () => {
    const input = (startsAt: Date, endsAt: Date) => ({
      image,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    });
    expect(bannerInputSchema.safeParse(input(at(0), at(30))).success).toBe(true);
    expect(bannerInputSchema.safeParse(input(at(0), at(31))).success).toBe(false);
    expect(bannerInputSchema.safeParse(input(at(2), at(1))).success).toBe(false);
  });

  it('needs a reason except to approve or restore', () => {
    expect(bannerActionSchema.safeParse({ action: 'approve' }).success).toBe(true);
    expect(bannerActionSchema.safeParse({ action: 'restore' }).success).toBe(true);
    expect(bannerActionSchema.safeParse({ action: 'reject' }).success).toBe(false);
    expect(bannerActionSchema.safeParse({ action: 'remove', reason: 'Misleading' }).success).toBe(
      true,
    );
  });
});

describe('BannersService (U-04, S-05)', () => {
  let shop: Record<string, unknown>;
  let current: Record<string, unknown> | null;
  let offer: Record<string, unknown> | null;
  const stored = {
    id: 'b1',
    image,
    startsAt: new Date(),
    endsAt: new Date(Date.now() + 7 * day),
    status: 'active',
    statusReason: null,
    reviewedAt: null,
    createdAt: new Date(),
    offer: null,
  };
  const db = {
    shop: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve(shop)),
      findUnique: jest.fn(() => Promise.resolve(shopWithPackage('premium'))),
    },
    offer: { findFirst: jest.fn(() => Promise.resolve(offer)) },
    banner: {
      findMany: jest.fn().mockResolvedValue([stored]),
      count: jest.fn().mockResolvedValue(1),
      create: jest.fn().mockResolvedValue(stored),
      findFirst: jest.fn(() => Promise.resolve(current)),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: jest.fn().mockResolvedValue(stored),
    },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const limits = { assertCanAdd: jest.fn() };
  const media = {
    url: (k: string) => ({
      key: k,
      url: `cdn/${k}`,
      sizes: { sm: `cdn/${k}`, md: `cdn/${k}`, lg: `cdn/${k}` },
    }),
    assertKeys: jest.fn(),
  };
  const service = new BannersService(
    prisma as unknown as PrismaService,
    limits as unknown as PlanLimitService,
    media as unknown as ShopMediaService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const input = (over: Record<string, unknown> = {}) => ({
    image,
    offerId: null,
    startsAt: new Date(),
    endsAt: new Date(Date.now() + 7 * day),
    ...over,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    shop = { status: 'live', pincode: '682030' };
    current = { status: 'active', endsAt: new Date(Date.now() + day) };
    offer = { status: 'active', validTo: new Date(Date.now() + 10 * day) };
  });

  it('adds a banner around the shop, live at once (no review), after the package check', async () => {
    const out = await service.create('s1', input({ offerId: 'o1' }));
    expect(media.assertKeys).toHaveBeenCalledWith(
      's1',
      ShopMediaKind.AREA_BANNER,
      [image],
      'image',
    );
    expect(limits.assertCanAdd).toHaveBeenCalledWith(db, 's1', 'banner');
    expect(db.banner.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ shopId: 's1', offerId: 'o1', status: 'active' }) as object,
      }),
    );
    expect(out).toMatchObject({
      id: 'b1',
      state: 'active',
      image: { url: `cdn/${image}` },
    });
  });

  it('refuses a package without banners (the limit check throws)', async () => {
    limits.assertCanAdd.mockRejectedValueOnce(
      Object.assign(new Error('limit'), { code: ErrorCode.PLAN_LIMIT_REACHED }),
    );
    await expect(errorCode(service.create('s1', input()))).resolves.toBe(
      ErrorCode.PLAN_LIMIT_REACHED,
    );
    expect(db.banner.create).not.toHaveBeenCalled();
  });

  it('refuses a suspended shop and a shop with no location', async () => {
    shop = { status: 'suspended', pincode: '682030' };
    await expect(errorCode(service.create('s1', input()))).resolves.toBe(ErrorCode.SHOP_SUSPENDED);
    shop = { status: 'setting_up', pincode: null };
    await expect(errorCode(service.create('s1', input()))).resolves.toBe(ErrorCode.CONFLICT);
  });

  it('links only a current offer of the shop, and ends by the offer’s end', async () => {
    offer = null;
    await expect(errorCode(service.create('s1', input({ offerId: 'o9' })))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    offer = { status: 'ended', validTo: new Date(Date.now() + 10 * day) };
    await expect(errorCode(service.create('s1', input({ offerId: 'o1' })))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    offer = { status: 'active', validTo: new Date(Date.now() + 3 * day) };
    await expect(errorCode(service.create('s1', input({ offerId: 'o1' })))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    await expect(
      errorCode(service.create('s1', input({ endsAt: new Date(Date.now() - 1000) }))),
    ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
    expect(db.banner.create).not.toHaveBeenCalled();
  });

  it('an edit (even of a rejected banner) goes live at once and checks the slot without itself', async () => {
    current = { status: 'rejected', endsAt: new Date(Date.now() + day) };
    await service.update('s1', 'b1', input());
    expect(limits.assertCanAdd).toHaveBeenCalledWith(db, 's1', 'banner', { excludeId: 'b1' });
    expect(db.banner.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'b1',
          shopId: 's1',
          status: { in: ['pending_review', 'active', 'rejected'] },
        }) as object,
        data: expect.objectContaining({
          status: 'active',
          statusReason: null,
          reviewedById: null,
        }) as object,
      }),
    );
  });

  it('can’t edit a paused, removed or ended banner, or another shop’s', async () => {
    for (const c of [
      { status: 'paused', endsAt: new Date(Date.now() + day) },
      { status: 'removed', endsAt: new Date(Date.now() + day) },
      { status: 'active', endsAt: new Date(Date.now() - 1000) },
    ]) {
      current = c;
      await expect(errorCode(service.update('s1', 'b1', input()))).resolves.toBe(
        ErrorCode.BANNER_STATE_INVALID,
      );
    }
    current = null;
    await expect(errorCode(service.update('s1', 'b1', input()))).resolves.toBe(ErrorCode.NOT_FOUND);
    expect(db.banner.updateMany).not.toHaveBeenCalled();
  });

  it('ending stops it now; ending again changes nothing; a removed one can’t be ended', async () => {
    current = {
      status: 'active',
      startsAt: new Date(Date.now() + day),
      endsAt: new Date(Date.now() + 5 * day),
    };
    await service.end('s1', 'b1');
    expect(db.banner.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { endsAt: expect.any(Date) as Date, startsAt: expect.any(Date) as Date },
      }),
    );
    jest.clearAllMocks();
    current = {
      status: 'active',
      startsAt: new Date(Date.now() - day),
      endsAt: new Date(Date.now() - 1000),
    };
    await service.end('s1', 'b1');
    expect(db.banner.updateMany).not.toHaveBeenCalled();
    current = { status: 'removed', startsAt: new Date(), endsAt: new Date(Date.now() + day) };
    await expect(errorCode(service.end('s1', 'b1'))).resolves.toBe(ErrorCode.BANNER_STATE_INVALID);
  });

  it('lists the banners with the slots in use and the package’s limit', async () => {
    await expect(service.list('s1')).resolves.toMatchObject({ usage: { used: 1, limit: 3 } });
    db.shop.findUnique.mockResolvedValueOnce(shopWithPackage('basic', { maxBanners: 2 }));
    await expect(service.list('s1')).resolves.toMatchObject({ usage: { limit: 0 } });
  });
});
