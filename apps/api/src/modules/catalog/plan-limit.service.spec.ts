import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PlanLimitService } from './plan-limit.service';

describe('PlanLimitService (rule 4, S-05)', () => {
  let planCode: string;
  let used: number;
  const tx = {
    $queryRaw: jest.fn(),
    shop: { findUniqueOrThrow: jest.fn(() => Promise.resolve({ planCode })) },
    plan: { findUnique: jest.fn().mockResolvedValue(null) }, // fall back to the defaults
    offer: { count: jest.fn(() => Promise.resolve(used)) },
    item: { count: jest.fn(() => Promise.resolve(used)) },
    coupon: { count: jest.fn(() => Promise.resolve(used)) },
  };
  const db = tx as unknown as Prisma.TransactionClient;
  const service = new PlanLimitService();
  const outcome = (p: Promise<void>) =>
    p.then(() => 'ok').catch((e: AppError) => ({ code: e.code, details: e.details }));
  const check = (resource: 'offer' | 'coupon', adding?: number) =>
    outcome(service.assertCanAdd(db, 's1', resource, { adding }));

  beforeEach(() => {
    jest.clearAllMocks();
    used = 0;
  });

  it('keeps offers and coupons off the Free plan', async () => {
    planCode = 'free';
    for (const resource of ['offer', 'coupon'] as const) {
      await expect(check(resource)).resolves.toMatchObject({
        code: ErrorCode.PLAN_LIMIT_REACHED,
        details: { resource, limit: 0, plan: 'free' },
      });
    }
    await expect(outcome(service.assertOffersAllowed(db, 's1'))).resolves.toMatchObject({
      details: { resource: 'offer', limit: 0, plan: 'free' },
    });
  });

  it('allows Basic 20 live offers and 3 coupons', async () => {
    planCode = 'basic';
    used = 19;
    await expect(check('offer')).resolves.toBe('ok');
    used = 20;
    await expect(check('offer')).resolves.toMatchObject({
      code: ErrorCode.PLAN_LIMIT_REACHED,
      details: { resource: 'offer', limit: 20, plan: 'basic' },
    });
    used = 2;
    await expect(check('coupon')).resolves.toBe('ok');
    used = 3;
    await expect(check('coupon')).resolves.toMatchObject({ details: { limit: 3 } });
  });

  it('allows Premium 80 live offers', async () => {
    planCode = 'premium';
    used = 79;
    await expect(check('offer')).resolves.toBe('ok');
    used = 80;
    await expect(check('offer')).resolves.toMatchObject({ details: { limit: 80 } });
  });

  it('lets a paid plan save drafts at its limit: a draft takes no slot', async () => {
    planCode = 'basic';
    used = 20;
    await expect(outcome(service.assertOffersAllowed(db, 's1'))).resolves.toBe('ok');
    expect(tx.offer.count).not.toHaveBeenCalled();
  });

  it('locks the shop row first', async () => {
    planCode = 'basic';
    await check('offer');
    expect(tx.$queryRaw).toHaveBeenCalled();
  });

  it('counts only published offers not yet ended, and live coupons; never items', async () => {
    planCode = 'premium';
    await check('offer');
    expect(tx.offer.count).toHaveBeenCalledWith({
      where: { shopId: 's1', status: 'active', validTo: { gt: expect.any(Date) as unknown } },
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
