import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { shopWithPackage } from '../../testing/package-row';
import { PlanLimitService } from './plan-limit.service';

describe('PlanLimitService (rule 4, S-05)', () => {
  /** The shop's package (PACKAGE_DEFAULTS code); null = no package = Free. */
  let pkg: string | null;
  let over: Record<string, unknown>;
  let used: number;
  const tx = {
    $queryRaw: jest.fn(),
    shop: { findUnique: jest.fn(() => Promise.resolve(shopWithPackage(pkg, over))) },
    offer: { count: jest.fn(() => Promise.resolve(used)) },
    item: { count: jest.fn(() => Promise.resolve(used)) },
    coupon: { count: jest.fn(() => Promise.resolve(used)) },
    banner: { count: jest.fn(() => Promise.resolve(used)) },
  };
  const db = tx as unknown as Prisma.TransactionClient;
  const service = new PlanLimitService();
  const outcome = (p: Promise<void>) =>
    p.then(() => 'ok').catch((e: AppError) => ({ code: e.code, details: e.details }));
  const check = (resource: 'offer' | 'coupon' | 'banner', adding?: number) =>
    outcome(service.assertCanAdd(db, 's1', resource, { adding }));

  beforeEach(() => {
    jest.clearAllMocks();
    used = 0;
    over = {};
  });

  it('keeps offers and coupons off Free, also for a shop with no package', async () => {
    for (const code of ['free', null]) {
      pkg = code;
      for (const resource of ['offer', 'coupon'] as const) {
        await expect(check(resource)).resolves.toMatchObject({
          code: ErrorCode.PLAN_LIMIT_REACHED,
          details: { resource, limit: 0, plan: 'free', package: 'free' },
        });
      }
      await expect(outcome(service.assertOffersAllowed(db, 's1'))).resolves.toMatchObject({
        details: { resource: 'offer', limit: 0, plan: 'free' },
      });
    }
  });

  it('coupon-only posts need a package with coupons; they never take an offer slot', async () => {
    pkg = 'starter_delivery';
    await expect(outcome(service.assertCouponsAllowed(db, 's1'))).resolves.toMatchObject({
      details: { resource: 'coupon', limit: 0 },
    });
    pkg = 'basic';
    await expect(outcome(service.assertCouponsAllowed(db, 's1'))).resolves.toBe('ok');
    await check('offer');
    expect(tx.offer.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ kind: 'offer', status: 'active' }) as unknown,
    });
  });

  it('a 5-post package allows 5 live offers and no coupons', async () => {
    pkg = 'starter_delivery';
    used = 4;
    await expect(check('offer')).resolves.toBe('ok');
    used = 5;
    await expect(check('offer')).resolves.toMatchObject({
      details: { resource: 'offer', limit: 5, plan: 'starter', package: 'starter_delivery' },
    });
    used = 0;
    await expect(check('coupon')).resolves.toMatchObject({
      details: { resource: 'coupon', limit: 0 },
    });
  });

  it('banners are Premium only, up to the package’s banner limit', async () => {
    pkg = 'premium_appointments';
    used = 2;
    await expect(check('banner')).resolves.toBe('ok');
    used = 3;
    await expect(check('banner')).resolves.toMatchObject({
      code: ErrorCode.PLAN_LIMIT_REACHED,
      details: { resource: 'banner', limit: 3, plan: 'premium' },
    });
    expect(tx.banner.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        shopId: 's1',
        status: { in: ['pending_review', 'active', 'paused'] },
        endsAt: { gt: expect.any(Date) as Date },
      }) as object,
    });
    // A Basic package never has banners, even if a row says otherwise.
    pkg = 'basic';
    over = { maxBanners: 2 };
    used = 0;
    await expect(check('banner')).resolves.toMatchObject({
      details: { resource: 'banner', limit: 0, plan: 'basic' },
    });
  });

  it('uses the limits the admin set on the package, not the level', async () => {
    pkg = 'basic_appointments';
    over = { maxOffers: 12, maxCoupons: 5 };
    used = 11;
    await expect(check('offer')).resolves.toBe('ok');
    used = 12;
    await expect(check('offer')).resolves.toMatchObject({ details: { limit: 12 } });
    used = 4;
    await expect(check('coupon')).resolves.toBe('ok');
  });

  it('a paid package set to 0 offers can’t post offers, not even drafts', async () => {
    pkg = 'basic';
    over = { maxOffers: 0 };
    await expect(outcome(service.assertOffersAllowed(db, 's1'))).resolves.toMatchObject({
      code: ErrorCode.PLAN_LIMIT_REACHED,
      details: { resource: 'offer', limit: 0 },
    });
  });

  it('allows Basic 15 live offers and 10 coupons', async () => {
    pkg = 'basic';
    used = 14;
    await expect(check('offer')).resolves.toBe('ok');
    used = 15;
    await expect(check('offer')).resolves.toMatchObject({
      code: ErrorCode.PLAN_LIMIT_REACHED,
      details: { resource: 'offer', limit: 15, plan: 'basic' },
    });
    used = 9;
    await expect(check('coupon')).resolves.toBe('ok');
    used = 10;
    await expect(check('coupon')).resolves.toMatchObject({ details: { limit: 10 } });
  });

  it('allows Premium 30 live offers and 30 coupons', async () => {
    pkg = 'premium';
    used = 29;
    await expect(check('offer')).resolves.toBe('ok');
    used = 30;
    await expect(check('offer')).resolves.toMatchObject({ details: { limit: 30 } });
    await expect(check('coupon')).resolves.toMatchObject({ details: { limit: 30 } });
  });

  it('lets a paid plan save drafts at its limit: a draft takes no slot', async () => {
    pkg = 'basic';
    used = 20;
    await expect(outcome(service.assertOffersAllowed(db, 's1'))).resolves.toBe('ok');
    expect(tx.offer.count).not.toHaveBeenCalled();
  });

  it('locks the shop row first', async () => {
    pkg = 'basic';
    await check('offer');
    expect(tx.$queryRaw).toHaveBeenCalled();
  });

  it('counts only published offers not yet ended, and live coupons; never items', async () => {
    pkg = 'premium';
    await check('offer');
    expect(tx.offer.count).toHaveBeenCalledWith({
      where: {
        shopId: 's1',
        kind: 'offer',
        status: 'active',
        validTo: { gt: expect.any(Date) as unknown },
      },
    });
    await check('coupon');
    expect(tx.coupon.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        isActive: true,
        offer: { status: { notIn: ['ended', 'removed'] } },
      }) as unknown,
    });
    expect(tx.item.count).not.toHaveBeenCalled();
  });
});
