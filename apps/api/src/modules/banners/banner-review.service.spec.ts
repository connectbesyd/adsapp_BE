import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { NotifierService } from '../notifications/notifier.service';
import type { ShopMediaService } from '../shops/shop-media.service';
import { BannerReviewService } from './banner-review.service';

describe('BannerReviewService (A-11c)', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'b1',
    image: 'shops/s1/area_banner/x.jpg',
    startsAt: new Date(),
    endsAt: new Date(Date.now() + 86_400_000),
    status: 'pending_review',
    statusReason: null,
    reviewedAt: null,
    createdAt: new Date(),
    offer: null,
    shop: {
      id: 's1',
      name: 'Anu Stores',
      slug: 'anu-stores',
      status: 'live',
      ownerId: 'u1',
      package: { name: 'Premium', maxBanners: 3, plan: { code: 'premium' } },
    },
    reviewedBy: null,
    ...over,
  });
  let banner: ReturnType<typeof row> | null;
  const db = {
    banner: {
      findUnique: jest.fn(() => Promise.resolve(banner)),
      findMany: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    activityLog: { create: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const notifier = { notify: jest.fn() };
  const service = new BannerReviewService(
    prisma as unknown as PrismaService,
    notifier as unknown as NotifierService,
    { url: (k: string) => k } as unknown as ShopMediaService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    banner = row();
  });

  it('approves a waiting banner: reviewer recorded, logged, owner told', async () => {
    const out = await service.act('m1', 'b1', { action: 'approve' }, '1.2.3.4');
    expect(db.banner.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', status: { in: ['pending_review'] } },
      data: expect.objectContaining({
        status: 'active',
        statusReason: null,
        reviewedById: 'm1',
        reviewedAt: expect.any(Date) as Date,
      }) as object,
    });
    expect(db.activityLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'banner.approve',
        targetId: 'b1',
        ip: '1.2.3.4',
      }) as object,
    });
    expect(notifier.notify).toHaveBeenCalledWith([
      expect.objectContaining({ userId: 'u1', type: 'banner_update', link: '/shop/banners' }),
    ]);
    expect(out.shop).toMatchObject({ premium: true, packageName: 'Premium' });
  });

  it('pausing and removing keep the reason; neither changes the reviewer', async () => {
    banner = row({ status: 'active' });
    await service.act('m1', 'b1', { action: 'pause', reason: 'Wrong price shown' }, null);
    expect(db.banner.updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', status: { in: ['active'] } },
      data: { status: 'paused', statusReason: 'Wrong price shown' },
    });
    await service.act('m1', 'b1', { action: 'remove', reason: 'Offensive' }, null);
    expect(db.banner.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'b1', status: { in: ['pending_review', 'active', 'paused', 'rejected'] } },
      data: { status: 'removed', statusReason: 'Offensive' },
    });
  });

  it('refuses a move the status doesn’t allow, and tells nobody', async () => {
    banner = row({ status: 'removed' });
    db.banner.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(errorCode(service.act('m1', 'b1', { action: 'approve' }, null))).resolves.toBe(
      ErrorCode.BANNER_STATE_INVALID,
    );
    expect(db.activityLog.create).not.toHaveBeenCalled();
    expect(notifier.notify).not.toHaveBeenCalled();
  });

  it('a missing banner is NOT_FOUND', async () => {
    banner = null;
    await expect(errorCode(service.act('m1', 'b1', { action: 'approve' }, null))).resolves.toBe(
      ErrorCode.NOT_FOUND,
    );
  });

  it('the review queue is oldest first; other statuses newest first', async () => {
    db.banner.findMany.mockResolvedValue([]);
    await service.queue({ status: 'pending_review', limit: 50, cursor: 'c1' });
    expect(db.banner.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'pending_review', id: { gt: 'c1' } },
        orderBy: { id: 'asc' },
        take: 51,
      }),
    );
    await service.queue({ status: 'active', limit: 50, cursor: 'c1' });
    expect(db.banner.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { status: 'active', id: { lt: 'c1' } },
        orderBy: { id: 'desc' },
      }),
    );
  });
});
