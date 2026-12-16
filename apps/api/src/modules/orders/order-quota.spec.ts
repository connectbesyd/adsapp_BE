import { ErrorCode, indiaMonthStart } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { assertOrderRoom, COUNTED_ORDER_STATUSES } from './order-quota';

describe('Orders a month per package (rule 4, 13 Dec 2026)', () => {
  const tx = {
    $executeRaw: jest.fn(),
    order: { count: jest.fn() },
  };
  const db = tx as unknown as Prisma.TransactionClient;
  const now = new Date('2026-12-20T10:00:00Z');
  const shop = (maxOrdersMonthly: number, includesDelivery = true) => ({
    id: 's1',
    name: 'Ravi Stores',
    package: { includesDelivery, maxOrdersMonthly },
  });
  const outcome = (p: Promise<unknown>) =>
    p.then(() => 'ok').catch((e: AppError) => ({ code: e.code, details: e.details }));

  beforeEach(() => jest.clearAllMocks());

  it('takes orders until the package limit, then refuses with SHOP_ORDER_LIMIT', async () => {
    tx.order.count.mockResolvedValueOnce(999);
    await expect(outcome(assertOrderRoom(db, shop(1000), now))).resolves.toBe('ok');
    tx.order.count.mockResolvedValueOnce(1000);
    await expect(outcome(assertOrderRoom(db, shop(1000), now))).resolves.toEqual({
      code: ErrorCode.SHOP_ORDER_LIMIT,
      details: { limit: 1000 },
    });
  });

  it('counts this India month only, without rejected and cancelled orders', async () => {
    tx.order.count.mockResolvedValueOnce(0);
    await assertOrderRoom(db, shop(2000), now);
    expect(tx.order.count).toHaveBeenCalledWith({
      where: {
        shopId: 's1',
        status: { in: [...COUNTED_ORDER_STATUSES] },
        createdAt: { gte: indiaMonthStart(now) },
      },
    });
    expect(COUNTED_ORDER_STATUSES).not.toContain('rejected');
    expect(COUNTED_ORDER_STATUSES).not.toContain('cancelled');
    // The India month starts at 00:00 IST on the 1st (18:30 UTC the day before).
    expect(indiaMonthStart(now).toISOString()).toBe('2026-11-30T18:30:00.000Z');
  });

  it('locks per shop first, so two orders at once cannot both take the last one', async () => {
    tx.order.count.mockResolvedValueOnce(0);
    await assertOrderRoom(db, shop(50), now);
    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.order.count.mock.invocationCallOrder[0]!,
    );
  });

  it('has no monthly limit while a package without Delivery still has Delivery on (overlap)', async () => {
    await expect(outcome(assertOrderRoom(db, shop(0, false), now))).resolves.toBe('ok');
    await expect(
      outcome(assertOrderRoom(db, { id: 's1', name: 'x', package: null }, now)),
    ).resolves.toBe('ok');
    expect(tx.order.count).not.toHaveBeenCalled();
  });
});
