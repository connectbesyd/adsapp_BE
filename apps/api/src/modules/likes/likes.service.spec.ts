import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { LikesService } from './likes.service';

describe('LikesService (U-29)', () => {
  let liveOffer: { shop: { ownerId: string } } | null;
  let liveEvent: { userId: string } | null;
  let likes: number;
  let likedRow: boolean;
  const db = {
    offer: {
      findFirst: jest.fn(() => Promise.resolve(liveOffer)),
      findUnique: jest.fn(() => Promise.resolve({ likeCount: likes })),
      update: jest.fn(() => {
        likes += 1;
        return Promise.resolve({});
      }),
    },
    localEvent: {
      findFirst: jest.fn(() => Promise.resolve(liveEvent)),
      findUnique: jest.fn(() => Promise.resolve({ likeCount: likes })),
      update: jest.fn(),
    },
    eventLike: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn(),
      findUnique: jest.fn(() => Promise.resolve({ userId: 'u1' })),
    },
    offerLike: {
      createMany: jest.fn(),
      deleteMany: jest.fn(),
      findUnique: jest.fn(() => Promise.resolve(likedRow ? { userId: 'u1' } : null)),
    },
    $executeRaw: jest.fn(() => {
      likes = Math.max(0, likes - 1);
      return Promise.resolve(1);
    }),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const rateLimit = { consume: jest.fn() };
  const service = new LikesService(
    prisma as unknown as PrismaService,
    rateLimit as unknown as RateLimitService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    liveOffer = { shop: { ownerId: 'owner-1' } };
    liveEvent = { userId: 'poster-1' };
    likes = 0;
    likedRow = false;
  });

  it('likes a live offer once: a second like changes nothing', async () => {
    db.offerLike.createMany.mockResolvedValueOnce({ count: 1 });
    likedRow = true;
    await expect(service.likeOffer('u1', 'o1')).resolves.toEqual({ liked: true, likeCount: 1 });
    expect(db.offerLike.createMany).toHaveBeenCalledWith({
      data: [{ userId: 'u1', offerId: 'o1' }],
      skipDuplicates: true,
    });

    db.offerLike.createMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.likeOffer('u1', 'o1')).resolves.toEqual({ liked: true, likeCount: 1 });
    expect(db.offer.update).toHaveBeenCalledTimes(1);
  });

  it("owners can't like their own shop's offers", async () => {
    await expect(errorCode(service.likeOffer('owner-1', 'o1'))).resolves.toBe(ErrorCode.FORBIDDEN);
    expect(db.offerLike.createMany).not.toHaveBeenCalled();
  });

  it('only live offers of live shops can be liked', async () => {
    liveOffer = null;
    await expect(errorCode(service.likeOffer('u1', 'o1'))).resolves.toBe(ErrorCode.NOT_FOUND);
    const [query] = db.offer.findFirst.mock.calls[0] as unknown as [{ where: object }];
    expect(query.where).toMatchObject({ status: 'active', shop: { status: 'live' } });
  });

  it('unliking lowers the count only when there was a like, and works on ended offers too', async () => {
    likes = 3;
    db.offerLike.deleteMany.mockResolvedValueOnce({ count: 1 });
    await expect(service.unlikeOffer('u1', 'o1')).resolves.toEqual({ liked: false, likeCount: 2 });
    db.offerLike.deleteMany.mockResolvedValueOnce({ count: 0 });
    await expect(service.unlikeOffer('u1', 'o1')).resolves.toEqual({ liked: false, likeCount: 2 });
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    expect(db.offer.findFirst).not.toHaveBeenCalled();
  });

  it("posters can't like their own event; others can, once it is live", async () => {
    await expect(errorCode(service.likeEvent('poster-1', 'e1'))).resolves.toBe(ErrorCode.FORBIDDEN);
    expect(db.eventLike.createMany).not.toHaveBeenCalled();
    await expect(service.likeEvent('u1', 'e1')).resolves.toMatchObject({ liked: true });
    expect(db.localEvent.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: { likeCount: { increment: 1 } },
    });
    liveEvent = null;
    await expect(errorCode(service.likeEvent('u1', 'e1'))).resolves.toBe(ErrorCode.NOT_FOUND);
  });

  it('rate-limits likes per user', async () => {
    rateLimit.consume.mockRejectedValueOnce(new Error('RATE_LIMITED'));
    await expect(service.likeOffer('u1', 'o1')).rejects.toThrow('RATE_LIMITED');
    expect(rateLimit.consume).toHaveBeenCalledWith('like:u1', 60, 60, expect.any(String));
    expect(db.offerLike.createMany).not.toHaveBeenCalled();
  });
});
