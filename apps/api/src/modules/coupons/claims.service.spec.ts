import { COUPON_CODE_ALPHABET, ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import { argOf } from '../../testing/mock-args';
import { ClaimsService, claimStatus, generateCouponCode } from './claims.service';
import type { EventsService } from '../analytics/events.service';

const day = 86_400_000;
const now = Date.now();

describe('ClaimsService (U-14, rule 5)', () => {
  let coupon: Record<string, unknown> | null;
  let existing: unknown;
  let updated: number;
  const db = {
    coupon: { findUnique: jest.fn(() => Promise.resolve(coupon)) },
    couponClaim: {
      findUnique: jest.fn(({ where }: { where: { code?: string } }) =>
        Promise.resolve(where.code ? null : existing),
      ),
      create: jest.fn().mockResolvedValue({ id: 'cl1' }),
      findUniqueOrThrow: jest.fn(),
    },
    $executeRaw: jest.fn(() => Promise.resolve(updated)),
  };
  const prisma = {
    ...db,
    $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)),
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const service = new ClaimsService(
    prisma as unknown as PrismaService,
    { consume: jest.fn() } as unknown as RateLimitService,
    { publicUrl: (k: string) => k } as unknown as StorageService,
    { record: jest.fn() } as unknown as EventsService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const live = (extra: Record<string, unknown> = {}) => ({
    shopId: 's1',
    isActive: true,
    expiresAt: new Date(now + day),
    offer: { status: 'active', validFrom: new Date(now - day), validTo: new Date(now + day) },
    shop: { status: 'live', ownerId: 'owner', staff: [] },
    ...extra,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    coupon = live();
    existing = null;
    updated = 1;
    db.couponClaim.findUniqueOrThrow.mockResolvedValue({
      id: 'cl1',
      code: 'ABCDEFGH',
      qrToken: 'qr',
      status: 'issued',
      expiresAt: new Date(now + day),
      redeemedAt: null,
      createdAt: new Date(),
      coupon: {
        offer: {
          id: 'o1',
          title: 'T',
          discountType: 'percent',
          discountValue: 10,
          buyQty: null,
          getQty: null,
          terms: null,
          poster: null,
        },
      },
      shop: {
        id: 's1',
        slug: 'x',
        name: 'X',
        logo: null,
        addressLine: null,
        timings: null,
        whatsapp: null,
      },
    });
  });

  it('claims with one conditional UPDATE and issues a code and QR token', async () => {
    const result = await service.claim('u1', 'c1');
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    const { data } = argOf<{ data: { code: string; qrToken: string } }>(db.couponClaim.create);
    expect(data.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(data.qrToken.length).toBeGreaterThanOrEqual(32);
    expect(result.status).toBe('active');
  });

  it('is sold out when the conditional UPDATE changes nothing', async () => {
    updated = 0;
    await expect(errorCode(service.claim('u1', 'c1'))).resolves.toBe(ErrorCode.COUPON_SOLD_OUT);
    expect(db.couponClaim.create).not.toHaveBeenCalled();
  });

  it('allows one coupon per person', async () => {
    existing = { id: 'cl0' };
    await expect(errorCode(service.claim('u1', 'c1'))).resolves.toBe(ErrorCode.ALREADY_CLAIMED);
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it("is unavailable when the offer, coupon or shop isn't live", async () => {
    for (const c of [
      live({ isActive: false }),
      live({ expiresAt: new Date(now - 1) }),
      live({
        offer: { status: 'paused', validFrom: new Date(now - day), validTo: new Date(now + day) },
      }),
      live({
        offer: {
          status: 'active',
          validFrom: new Date(now + day),
          validTo: new Date(now + 2 * day),
        },
      }),
      live({ shop: { status: 'going_live', ownerId: 'owner', staff: [] } }),
      null,
    ]) {
      coupon = c;
      await expect(errorCode(service.claim('u1', 'c1'))).resolves.toBe(
        ErrorCode.COUPON_UNAVAILABLE,
      );
    }
  });

  it("stops owners and staff claiming their own shop's coupon", async () => {
    await expect(errorCode(service.claim('owner', 'c1'))).resolves.toBe(ErrorCode.OWN_SHOP_COUPON);
    coupon = live({ shop: { status: 'live', ownerId: 'owner', staff: [{ id: 'st' }] } });
    await expect(errorCode(service.claim('staff', 'c1'))).resolves.toBe(ErrorCode.OWN_SHOP_COUPON);
  });

  it('works out active, redeemed and expired', () => {
    expect(claimStatus({ status: 'issued', expiresAt: new Date(now + day) })).toBe('active');
    expect(claimStatus({ status: 'issued', expiresAt: new Date(now - 1) })).toBe('expired');
    expect(claimStatus({ status: 'redeemed', expiresAt: new Date(now - 1) })).toBe('redeemed');
  });

  it('makes codes from the easy-to-read alphabet only', () => {
    for (let i = 0; i < 200; i++) {
      for (const ch of generateCouponCode()) expect(COUPON_CODE_ALPHABET).toContain(ch);
    }
  });
});
