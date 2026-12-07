import type Redis from 'ioredis';
import type { SettingsService } from '../../../common/settings/settings.service';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { NotifyFollowersJobData } from '../notification-jobs';
import type { NotifierService } from '../notifier.service';
import { shopWithPackage } from '../../../testing/package-row';
import { FollowerFanoutService } from './follower-fanout.service';

const DAY = 86_400_000;
const uid = (n: number) => `u${String(n).padStart(4, '0')}`;

describe('FollowerFanoutService (S-10, U-13)', () => {
  let offer: Record<string, unknown> | null;
  let followers: string[];
  let claimed: number;
  let capCount: number;
  let planNotifies: boolean;
  const prisma = {
    offer: {
      findUnique: jest.fn(() => Promise.resolve(offer)),
      updateMany: jest.fn(() => Promise.resolve({ count: claimed })),
    },
    coupon: { updateMany: jest.fn(() => Promise.resolve({ count: claimed })) },
    shop: {
      findUnique: jest.fn(() =>
        Promise.resolve(shopWithPackage('basic', { notifyFollowers: planNotifies })),
      ),
    },
    follow: {
      findMany: jest.fn((args: { where: { userId?: { gt: string } }; take: number }) => {
        const after = args.where.userId?.gt ?? '';
        return Promise.resolve(
          followers
            .filter((f) => f > after)
            .slice(0, args.take)
            .map((userId) => ({ userId })),
        );
      }),
    },
    notification: { createMany: jest.fn() },
  };
  const notifier = { push: jest.fn(), announceOffer: jest.fn() };
  const redis = { incr: jest.fn(() => Promise.resolve(capCount)), expire: jest.fn() };
  const service = new FollowerFanoutService(
    prisma as unknown as PrismaService,
    notifier as unknown as NotifierService,
    {
      get: jest.fn().mockResolvedValue({ followerNotifyDailyCap: 3 }),
    } as unknown as SettingsService,
    redis as unknown as Redis,
  );
  const job = (data: NotifyFollowersJobData = { offerId: 'o1', kind: 'offer' }) => {
    const j = {
      data,
      updateData: jest.fn((d: NotifyFollowersJobData) => {
        j.data = d;
        return Promise.resolve();
      }),
    };
    return j;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    offer = {
      id: 'o1',
      title: 'Diwali sale',
      status: 'active',
      validFrom: new Date(Date.now() - DAY),
      validTo: new Date(Date.now() + DAY),
      discountType: 'percent',
      discountValue: 20,
      buyQty: null,
      getQty: null,
      shop: { id: 's1', slug: 'rani', name: 'Rani', status: 'live', planCode: 'basic' },
      coupon: null,
    };
    followers = Array.from({ length: 1203 }, (_, i) => uid(i));
    claimed = 1;
    capCount = 1;
    planNotifies = true;
  });

  it('claims the offer once, then notifies every follower in batches of 500', async () => {
    const j = job();
    await expect(service.run(j)).resolves.toEqual({ sent: 1203 });
    expect(prisma.offer.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', notifiedAt: null },
      data: { notifiedAt: expect.any(Date) as unknown },
    });
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(3); // 500 + 500 + 203
    expect(notifier.push).toHaveBeenCalledTimes(3);
    // Only followers who didn't mute the shop or turn offer notifications off.
    expect(prisma.follow.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          muted: false,
          user: { status: 'active', notifyOffers: true },
        }) as unknown,
      }),
    );
  });

  it('a retry resumes after the last batch done', async () => {
    const j = job({
      offerId: 'o1',
      kind: 'offer',
      message: {
        shopId: 's1',
        type: 'new_offer',
        title: 't',
        body: 'b',
        link: '/s/rani/offers/o1',
      },
      cursor: uid(999),
      sent: 1000,
    });
    await expect(service.run(j)).resolves.toEqual({ sent: 1203 });
    expect(prisma.offer.updateMany).not.toHaveBeenCalled();
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(1);
  });

  it('announced already, shop not live, or a package without notifications: nothing is sent', async () => {
    claimed = 0;
    await expect(service.run(job())).resolves.toEqual({ skipped: 'already announced' });
    claimed = 1;
    offer = { ...offer, shop: { ...(offer!.shop as object), status: 'paused' } };
    await expect(service.run(job())).resolves.toEqual({ skipped: 'shop not live' });
    offer = { ...offer, shop: { ...(offer.shop as object), status: 'live' } };
    planNotifies = false;
    await expect(service.run(job())).resolves.toEqual({
      skipped: 'package does not notify followers',
    });
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it('stops at the daily cap per shop', async () => {
    capCount = 4;
    await expect(service.run(job())).resolves.toEqual({ skipped: 'daily cap reached' });
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it('an offer that starts later is queued again for its start', async () => {
    const start = new Date(Date.now() + DAY);
    offer = { ...offer, validFrom: start };
    await service.run(job());
    expect(notifier.announceOffer).toHaveBeenCalledWith('o1', 'offer', start);
    expect(prisma.offer.updateMany).not.toHaveBeenCalled();
  });
});
