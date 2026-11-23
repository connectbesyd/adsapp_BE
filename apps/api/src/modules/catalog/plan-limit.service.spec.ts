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
    item: { count: jest.fn(() => Promise.resolve(used)) },
    coupon: { count: jest.fn(() => Promise.resolve(used)) },
  };
  const service = new PlanLimitService();
  const check = (resource: 'offer' | 'offer_item' | 'coupon', adding?: number) =>
    service
      .assertCanAdd(tx as unknown as Prisma.TransactionClient, 's1', resource, { adding })
      .then(() => 'ok')
      .catch((e: AppError) => ({ code: e.code, details: e.details }));

  beforeEach(() => {
    jest.clearAllMocks();
    used = 0;
  });

  it('keeps offers, offer items and coupons off the Free plan', async () => {
    planCode = 'free';
    for (const resource of ['offer', 'offer_item', 'coupon'] as const) {
      await expect(check(resource)).resolves.toMatchObject({
        code: ErrorCode.PLAN_LIMIT_REACHED,
        details: { resource, limit: 0, plan: 'free' },
      });
    }
  });

  it('allows Basic up to 20 offer items and 3 coupons', async () => {
    planCode = 'basic';
    used = 19;
    await expect(check('offer_item')).resolves.toBe('ok');
    used = 20;
    await expect(check('offer_item')).resolves.toMatchObject({ details: { limit: 20 } });
    used = 2;
    await expect(check('coupon')).resolves.toBe('ok');
    used = 3;
    await expect(check('coupon')).resolves.toMatchObject({ details: { limit: 3 } });
    await expect(check('offer')).resolves.toBe('ok');
  });

  it('checks a bulk add as a whole, and locks the shop row first', async () => {
    planCode = 'basic';
    used = 15;
    await expect(check('offer_item', 5)).resolves.toBe('ok');
    await expect(check('offer_item', 6)).resolves.toMatchObject({
      code: ErrorCode.PLAN_LIMIT_REACHED,
    });
    expect(tx.$queryRaw).toHaveBeenCalled();
  });

  it('counts only visible offer items and live coupons', async () => {
    planCode = 'premium';
    await check('offer_item');
    expect(tx.item.count).toHaveBeenCalledWith({
      where: { shopId: 's1', offerPrice: { not: null }, isHidden: false },
    });
    await check('coupon');
    expect(tx.coupon.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        isActive: true,
        offer: { status: { notIn: ['ended', 'removed'] } },
      }) as unknown,
    });
  });
});
