import { ErrorCode, SAVE_LIMITS } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import { offerOpens, SavesService } from './saves.service';

describe('SavesService (U-39)', () => {
  let liveOffer: { id: string } | null;
  let liveShop: { id: string } | null;
  let savedRow: { userId: string } | null;
  let savedCount: number;
  const db = {
    offer: { findFirst: jest.fn(() => Promise.resolve(liveOffer)) },
    shop: { findFirst: jest.fn(() => Promise.resolve(liveShop)) },
    savedOffer: {
      findUnique: jest.fn(() => Promise.resolve(savedRow)),
      count: jest.fn(() => Promise.resolve(savedCount)),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn(),
    },
    savedShop: {
      findUnique: jest.fn(() => Promise.resolve(savedRow)),
      count: jest.fn(() => Promise.resolve(savedCount)),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn(),
    },
    couponClaim: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const rateLimit = { consume: jest.fn() };
  const storage = { media: jest.fn((key: string) => ({ key, url: `cdn/${key}` })) };
  const service = new SavesService(
    db as unknown as PrismaService,
    rateLimit as unknown as RateLimitService,
    storage as unknown as StorageService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    liveOffer = { id: 'o1' };
    liveShop = { id: 's1' };
    savedRow = null;
    savedCount = 0;
  });

  it('saves a live offer of a live shop', async () => {
    await expect(service.saveOffer('u1', 'o1')).resolves.toEqual({ saved: true });
    const [query] = db.offer.findFirst.mock.calls[0] as unknown as [{ where: object }];
    expect(query.where).toMatchObject({
      id: 'o1',
      kind: 'offer',
      status: 'active',
      shop: { status: 'live' },
    });
    expect(db.savedOffer.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'u1', offerId: 'o1' }],
      skipDuplicates: true,
    });
  });

  it('saving twice changes nothing and skips the limit count', async () => {
    savedRow = { userId: 'u1' };
    await expect(service.saveOffer('u1', 'o1')).resolves.toEqual({ saved: true });
    expect(db.savedOffer.count).not.toHaveBeenCalled();
    expect(db.savedOffer.createMany).not.toHaveBeenCalled();
  });

  it('refuses an offer that is not live', async () => {
    liveOffer = null;
    await expect(errorCode(service.saveOffer('u1', 'o1'))).resolves.toBe(ErrorCode.NOT_FOUND);
    expect(db.savedOffer.createMany).not.toHaveBeenCalled();
  });

  it('refuses a new offer once the list is full', async () => {
    savedCount = SAVE_LIMITS.MAX_OFFERS;
    const err = await service.saveOffer('u1', 'o1').catch((e: AppError) => e);
    expect((err as AppError).code).toBe(ErrorCode.SAVE_LIMIT_REACHED);
    expect((err as AppError).details).toEqual({ kind: 'offer', limit: SAVE_LIMITS.MAX_OFFERS });
    expect(db.savedOffer.createMany).not.toHaveBeenCalled();
  });

  it('removing always works, even for an ended offer', async () => {
    liveOffer = null;
    await expect(service.unsaveOffer('u1', 'o1')).resolves.toEqual({ saved: false });
    expect(db.savedOffer.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u1', offerId: 'o1' },
    });
    expect(db.offer.findFirst).not.toHaveBeenCalled();
  });

  it('saves only live shops and caps the shop list', async () => {
    await expect(service.saveShop('u1', 's1')).resolves.toEqual({ saved: true });
    expect(db.shop.findFirst).toHaveBeenCalledWith({
      where: { id: 's1', status: 'live' },
      select: { id: true },
    });

    liveShop = null;
    await expect(errorCode(service.saveShop('u1', 's1'))).resolves.toBe(ErrorCode.NOT_FOUND);

    liveShop = { id: 's1' };
    savedCount = SAVE_LIMITS.MAX_SHOPS;
    await expect(errorCode(service.saveShop('u1', 's1'))).resolves.toBe(
      ErrorCode.SAVE_LIMIT_REACHED,
    );
  });

  it('every save and remove is rate limited per user', async () => {
    await service.saveShop('u1', 's1');
    await service.unsaveShop('u1', 's1');
    expect(rateLimit.consume).toHaveBeenCalledTimes(2);
    expect(rateLimit.consume).toHaveBeenNthCalledWith(
      1,
      'save:u1',
      expect.any(Number),
      expect.any(Number),
      expect.any(String),
    );
  });

  it('lists saved shops 20 a page, newest first, with hasMore', async () => {
    const row = (i: number) => ({
      createdAt: new Date(Date.UTC(2026, 11, 12, 0, i)),
      shop: {
        id: `s${i}`,
        slug: `shop-${i}`,
        name: `Shop ${i}`,
        logo: null,
        status: i === 0 ? 'paused' : 'live',
        addressLine: null,
        category: null,
      },
    });
    db.savedShop.findMany.mockResolvedValueOnce(
      Array.from({ length: SAVE_LIMITS.PAGE_SIZE + 1 }, (_, i) => row(i)),
    );
    const page = await service.shops('u1', 2);
    expect(page.items).toHaveLength(SAVE_LIMITS.PAGE_SIZE);
    expect(page).toMatchObject({ page: 2, hasMore: true });
    expect(page.items[0]).toMatchObject({ id: 's0', isLive: false });
    expect(db.savedShop.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'u1' },
        skip: SAVE_LIMITS.PAGE_SIZE,
        take: SAVE_LIMITS.PAGE_SIZE + 1,
      }),
    );
  });
});

describe('offerOpens (U-39)', () => {
  const now = new Date('2026-12-12T10:00:00Z');
  const base = {
    kind: 'offer' as const,
    status: 'active',
    validFrom: new Date('2026-12-01T00:00:00Z'),
    validTo: new Date('2026-12-31T00:00:00Z'),
    coupon: null,
    shop: { status: 'live' },
  };
  const coupon = {
    id: 'c1',
    isActive: true,
    expiresAt: new Date('2026-12-20T00:00:00Z'),
    claimedCount: 0,
    totalLimit: 10,
  };

  it('a live offer of a live shop opens', () => {
    expect(offerOpens(base, now, new Set())).toBe(true);
  });

  it('an ended, removed or paused-shop offer does not', () => {
    expect(offerOpens({ ...base, validTo: now }, now, new Set())).toBe(false);
    expect(offerOpens({ ...base, status: 'removed' }, now, new Set())).toBe(false);
    expect(offerOpens({ ...base, shop: { status: 'paused' } }, now, new Set())).toBe(false);
  });

  it('a coupon-only post opens while claimable, or for someone who claimed it', () => {
    const post = { ...base, kind: 'coupon' as const, coupon };
    expect(offerOpens(post, now, new Set())).toBe(true);
    const gone = { ...post, coupon: { ...coupon, claimedCount: 10 } };
    expect(offerOpens(gone, now, new Set())).toBe(false);
    expect(offerOpens(gone, now, new Set(['c1']))).toBe(true);
  });
});
