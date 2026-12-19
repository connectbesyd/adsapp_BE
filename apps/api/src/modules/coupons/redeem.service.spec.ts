import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { RedeemService } from './redeem.service';
import type { EventsService } from '../analytics/events.service';

const day = 86_400_000;

describe('RedeemService (S-13, rule 5)', () => {
  let claim: Record<string, unknown> | null;
  let updated: number;
  let misses: number;
  const rateLimit = {
    peek: jest.fn(() => Promise.resolve({ count: misses, retryAfter: 600 })),
    hit: jest.fn(),
  };
  const db = {
    couponClaim: {
      findUnique: jest.fn(() => Promise.resolve(claim)),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(claim)),
      updateMany: jest.fn(() => Promise.resolve({ count: updated })),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    coupon: { update: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const service = new RedeemService(
    prisma as unknown as PrismaService,
    { record: jest.fn() } as unknown as EventsService,
    rateLimit as unknown as RateLimitService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const row = (extra: Record<string, unknown> = {}) => ({
    id: 'cl1',
    couponId: 'c1',
    shopId: 's1',
    code: 'ABCD2345',
    status: 'issued',
    expiresAt: new Date(Date.now() + day),
    redeemedAt: null,
    user: { name: 'Asha Menon' },
    redeemedBy: null,
    coupon: {
      offer: {
        id: 'o1',
        title: 'T',
        discountType: 'flat',
        discountValue: 5000,
        buyQty: null,
        getQty: null,
        terms: null,
      },
    },
    ...extra,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    claim = row();
    updated = 1;
    misses = 0;
  });

  it('finds a typed code however it is written, or a QR token', async () => {
    await service.preview('s1', 'abcd-2345');
    expect(db.couponClaim.findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { code: 'ABCD2345' } }),
    );
    await service.preview('s1', 'q'.repeat(32));
    expect(db.couponClaim.findUnique).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { qrToken: 'q'.repeat(32) } }),
    );
  });

  it('shows only the first name in the preview (rule 13)', async () => {
    await expect(service.preview('s1', 'ABCD2345')).resolves.toMatchObject({
      customerFirstName: 'Asha',
      status: 'active',
      offer: { discountLabel: '₹50 off' },
    });
  });

  it('redeems with one conditional UPDATE scoped to the shop, and counts it', async () => {
    await service.redeem('s1', 'staff1', 'ABCD2345');
    expect(db.couponClaim.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'cl1',
        shopId: 's1',
        status: 'issued',
        expiresAt: { gt: expect.any(Date) as unknown },
      },
      data: { status: 'redeemed', redeemedAt: expect.any(Date) as unknown, redeemedById: 'staff1' },
    });
    expect(db.coupon.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { redeemedCount: { increment: 1 } },
    });
  });

  it('a second scan fails with ALREADY_REDEEMED', async () => {
    updated = 0;
    claim = row({ status: 'redeemed', redeemedAt: new Date() });
    await expect(errorCode(service.redeem('s1', 'u', 'ABCD2345'))).resolves.toBe(
      ErrorCode.ALREADY_REDEEMED,
    );
    expect(db.coupon.update).not.toHaveBeenCalled();
  });

  it('refuses an expired coupon', async () => {
    updated = 0;
    claim = row({ expiresAt: new Date(Date.now() - 1) });
    await expect(errorCode(service.redeem('s1', 'u', 'ABCD2345'))).resolves.toBe(
      ErrorCode.COUPON_EXPIRED,
    );
  });

  it("refuses another shop's coupon, or an unknown code", async () => {
    claim = row({ shopId: 's2' });
    await expect(errorCode(service.redeem('s1', 'u', 'ABCD2345'))).resolves.toBe(
      ErrorCode.NOT_YOUR_COUPON,
    );
    claim = null;
    await expect(errorCode(service.preview('s1', 'ZZZZ9999'))).resolves.toBe(
      ErrorCode.NOT_YOUR_COUPON,
    );
    expect(db.couponClaim.updateMany).not.toHaveBeenCalled();
  });

  it('counts wrong codes per shop and stops guessing past the limit', async () => {
    claim = null;
    await errorCode(service.preview('s1', 'ZZZZ9999'));
    expect(rateLimit.hit).toHaveBeenCalledWith('redeem-miss:s1', 20, 900);

    // A right code is never counted.
    rateLimit.hit.mockClear();
    claim = row();
    await service.preview('s1', 'ABCD2345');
    expect(rateLimit.hit).not.toHaveBeenCalled();

    // At the limit even a right code waits, and nothing is looked up.
    misses = 20;
    db.couponClaim.findUnique.mockClear();
    await expect(errorCode(service.redeem('s1', 'u', 'ABCD2345'))).resolves.toBe(
      ErrorCode.RATE_LIMITED,
    );
    expect(db.couponClaim.findUnique).not.toHaveBeenCalled();
  });

  it("counts today's redemptions on the server, not just the 20 listed", async () => {
    db.couponClaim.findMany.mockResolvedValue([]);
    db.couponClaim.count.mockResolvedValue(37);
    await expect(service.recent('s1')).resolves.toEqual({ redemptions: [], todayCount: 37 });
    const where = (db.couponClaim.count.mock.calls[0] as unknown as [{ where: { redeemedAt: { gte: Date } } }])[0].where;
    expect(where).toMatchObject({ shopId: 's1', status: 'redeemed' });
    // Since India midnight: 18:30 UTC the day before.
    expect(where.redeemedAt.gte.toISOString()).toMatch(/T18:30:00\.000Z$/);
  });
});
