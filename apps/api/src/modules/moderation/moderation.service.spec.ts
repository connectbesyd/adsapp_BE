import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { MailService } from '../../infra/mail/mail.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import type { ApprovalRequestsService } from '../approvals/approval-requests.service';
import type { RequestUser } from '../auth/decorators';
import type { NotifierService } from '../notifications/notifier.service';
import { ModerationService } from './moderation.service';
import type { ShopStatusService } from './shop-status.service';

const manager: RequestUser = { id: 'm1', role: 'manager', sessionId: 'x' };
const support: RequestUser = { id: 'sp', role: 'support', sessionId: 'x' };
const OFFER = '0196f2a0-0000-7000-8000-00000000000f';
const COUPON = '0196f2a0-0000-7000-8000-00000000000c';
const ITEM = '0196f2a0-0000-7000-8000-00000000000a';

describe('ModerationService (A-11)', () => {
  let shop: Record<string, unknown>;
  let dismissedCount: number;
  const db = {
    shop: {
      findUnique: jest.fn(() => Promise.resolve(shop)),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(shop)),
    },
    report: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'r1', reporterId: 'u1' },
        { id: 'r2', reporterId: 'u2' },
      ]),
      updateMany: jest.fn(),
      count: jest.fn(() => Promise.resolve(dismissedCount)),
    },
    offer: { findFirst: jest.fn().mockResolvedValue({ id: OFFER }) },
    coupon: {
      findFirst: jest.fn().mockResolvedValue({ id: COUPON }),
      update: jest.fn().mockResolvedValue({ offer: { title: 'Diwali sale' } }),
    },
    item: {
      findFirst: jest.fn().mockResolvedValue({ id: ITEM }),
      update: jest.fn().mockResolvedValue({ name: 'Bangles' }),
    },
    user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn() },
    activityLog: { create: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const shopStatus = { apply: jest.fn() };
  const notifier = { notify: jest.fn() };
  const approvals = {
    request: jest.fn().mockResolvedValue({ status: 'requested', approvalId: 'ap1' }),
  };
  const service = new ModerationService(
    prisma as unknown as PrismaService,
    {} as StorageService,
    shopStatus as unknown as ShopStatusService,
    notifier as unknown as NotifierService,
    approvals as unknown as ApprovalRequestsService,
    { send: jest.fn() } as unknown as MailService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    shop = { id: 's1', name: 'Rani', status: 'live', ownerId: 'o1' };
    dismissedCount = 1;
  });

  it('dismissing reports leaves the shop as it is and tells reporters', async () => {
    await service.resolve(manager, 's1', { action: 'dismiss', note: 'Shop is genuine' }, null);
    expect(shopStatus.apply).not.toHaveBeenCalled();
    expect(db.report.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'dismissed', handledById: 'm1' }) as unknown,
      }),
    );
    expect(notifier.notify).toHaveBeenCalledWith([
      expect.objectContaining({ userId: 'u1', type: 'report_outcome' }),
      expect.objectContaining({ userId: 'u2', type: 'report_outcome' }),
    ]);
  });

  it('a reporter with 3 dismissed reports in 90 days loses the report option', async () => {
    dismissedCount = 3;
    await service.resolve(manager, 's1', { action: 'dismiss', note: 'Shop is genuine' }, null);
    expect(db.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', canReport: true },
      data: { canReport: false },
    });
  });

  it('pausing marks the reports actioned', async () => {
    await service.resolve(manager, 's1', { action: 'pause', note: 'Fake offers' }, null);
    expect(shopStatus.apply).toHaveBeenCalledWith('s1', 'pause', 'Fake offers', {
      id: 'm1',
      ip: null,
    });
    expect(db.report.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'actioned' }) as unknown }),
    );
  });

  it("marks a removed coupon or item, so the shop can't switch it back on", async () => {
    await service.removeContent('m1', 's1', { type: 'coupon', id: COUPON }, 'Fake discount.');
    expect(db.coupon.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: COUPON },
        data: { isActive: false, removedAt: expect.any(Date) as Date },
      }),
    );
    await service.removeContent('m1', 's1', { type: 'item', id: ITEM }, 'Banned item.');
    expect(db.item.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ITEM },
        data: { isHidden: true, removedAt: expect.any(Date) as Date },
      }),
    );
    expect(db.activityLog.create).toHaveBeenCalledTimes(2);
    expect(notifier.notify).toHaveBeenCalledTimes(2);
  });

  it('support can only ask for content removal (approval request), nothing else', async () => {
    await expect(
      service.resolve(
        support,
        's1',
        { action: 'remove_content', note: 'Banned item', content: { type: 'offer', id: OFFER } },
        null,
      ),
    ).resolves.toMatchObject({ status: 'requested', approvalId: 'ap1', reportsResolved: 0 });
    expect(db.report.updateMany).not.toHaveBeenCalled();
    await expect(
      service
        .resolve(support, 's1', { action: 'pause', note: 'x x x' }, null)
        .catch((e: AppError) => e.code),
    ).resolves.toBe(ErrorCode.FORBIDDEN);
  });

  it('ranks and pages the queue in the database, one page of shops at a time', async () => {
    const groupBy = jest.fn().mockResolvedValue(
      ['s1', 's2', 's3'].map((shopId) => ({
        shopId,
        _count: { _all: 2 },
        _max: { createdAt: new Date(), handledAt: null },
      })),
    );
    const list = { findMany: jest.fn().mockResolvedValue([]) };
    Object.assign(db.report, { groupBy });
    Object.assign(db.shop, {
      findMany: jest.fn().mockResolvedValue([
        { id: 's1', name: 'A', slug: 'a', status: 'live', statusReason: null },
        { id: 's2', name: 'B', slug: 'b', status: 'live', statusReason: null },
      ]),
    });
    Object.assign(db.offer, list);
    Object.assign(db.coupon, list);
    Object.assign(db.item, list);
    db.report.findMany.mockResolvedValueOnce([]);

    const page = await service.queue({ view: 'open', page: 2, limit: 2 });

    expect(groupBy).toHaveBeenCalledWith(expect.objectContaining({ skip: 2, take: 3 }));
    expect(page.groups.map((g) => g.shop.id)).toEqual(['s1', 's2']);
    expect(page.nextPage).toBe(3);
  });
});
