import { COUPON_CODE_ALPHABET, ErrorCode } from '@adsapp/shared';
import type { ConfigService } from '@nestjs/config';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import { argOf } from '../../testing/mock-args';
import { phoneHash } from '../coins/coin-ledger';
import { ClaimsService, claimStatus, generateCouponCode } from './claims.service';
import type { EventsService } from '../analytics/events.service';

const day = 86_400_000;
const now = Date.now();

describe('ClaimsService (U-14, rule 5)', () => {
  let coupon: Record<string, unknown> | null;
  let existing: unknown;
  let updated: number;
  let claimer: { phone: string | null; phoneVerifiedAt: Date | null } | null;
  const db = {
    user: { findUnique: jest.fn(() => Promise.resolve(claimer)) },
    coupon: { findUnique: jest.fn(() => Promise.resolve(coupon)) },
    couponClaim: {
      // Only the code-uniqueness check uses findUnique: codes are always free here.
      findUnique: jest.fn(() => Promise.resolve(null)),
      findFirst: jest.fn(() => Promise.resolve(existing)),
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
    { get: () => 'test-secret' } as unknown as ConfigService<never, true>,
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
    claimer = { phone: '+919876543210', phoneVerifiedAt: new Date(now - day) };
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
          images: [],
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

  it('needs a verified phone before anything else', async () => {
    for (const c of [
      { phone: null, phoneVerifiedAt: null },
      { phone: '+919876543210', phoneVerifiedAt: null },
      null,
    ]) {
      claimer = c;
      await expect(errorCode(service.claim('u1', 'c1'))).resolves.toBe(
        ErrorCode.PHONE_NOT_VERIFIED,
      );
    }
    expect(db.coupon.findUnique).not.toHaveBeenCalled();
    expect(db.$executeRaw).not.toHaveBeenCalled();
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

  it('allows one coupon per phone, also across deleted and new accounts', async () => {
    const hash = phoneHash('test-secret', '+919876543210');
    await service.claim('u1', 'c1');
    const { where } = argOf<{ where: unknown }>(db.couponClaim.findFirst);
    expect(where).toEqual({ couponId: 'c1', OR: [{ userId: 'u1' }, { phoneHash: hash }] });
    const { data } = argOf<{ data: { phoneHash: string } }>(db.couponClaim.create);
    expect(data.phoneHash).toBe(hash);
    expect(data.phoneHash).not.toContain('9876543210');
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
