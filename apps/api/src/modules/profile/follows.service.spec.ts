import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import { FollowsService } from './follows.service';
import type { EventsService } from '../analytics/events.service';

describe('FollowsService (U-12)', () => {
  let shop: { status: string; ownerId: string } | null;
  let created: number;
  let deleted: number;
  const db = {
    shop: {
      findUnique: jest.fn(({ select }: { select: Record<string, boolean> }) =>
        Promise.resolve(select.followerCount ? { followerCount: 7 } : shop),
      ),
      update: jest.fn(),
    },
    follow: {
      createMany: jest.fn(() => Promise.resolve({ count: created })),
      deleteMany: jest.fn(() => Promise.resolve({ count: deleted })),
      findUnique: jest.fn().mockResolvedValue({ muted: false }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $executeRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const service = new FollowsService(
    prisma as unknown as PrismaService,
    { consume: jest.fn() } as unknown as RateLimitService,
    { publicUrl: (k: string) => k } as unknown as StorageService,
    { record: jest.fn() } as unknown as EventsService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    shop = { status: 'live', ownerId: 'owner' };
    created = 1;
    deleted = 1;
  });

  it('counts a follow once, even when tapped twice', async () => {
    await service.follow('u1', 's1');
    expect(db.shop.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { followerCount: { increment: 1 } },
    });
    created = 0;
    db.shop.update.mockClear();
    await expect(service.follow('u1', 's1')).resolves.toMatchObject({ following: true });
    expect(db.shop.update).not.toHaveBeenCalled();
  });

  it('lowers the count only when a follow was really removed', async () => {
    await service.unfollow('u1', 's1');
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
    deleted = 0;
    await service.unfollow('u1', 's1');
    expect(db.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("can't follow a shop that isn't live, or your own shop", async () => {
    shop = { status: 'paused', ownerId: 'owner' };
    await expect(errorCode(service.follow('u1', 's1'))).resolves.toBe(ErrorCode.NOT_FOUND);
    shop = { status: 'live', ownerId: 'u1' };
    await expect(errorCode(service.follow('u1', 's1'))).resolves.toBe(ErrorCode.FORBIDDEN);
    expect(db.follow.createMany).not.toHaveBeenCalled();
  });

  it("can't mute a shop you don't follow", async () => {
    await expect(errorCode(service.mute('u1', 's1', true))).resolves.toBe(ErrorCode.NOT_FOUND);
  });
});
