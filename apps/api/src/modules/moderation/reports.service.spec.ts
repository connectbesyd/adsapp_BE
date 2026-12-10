import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import type { NotifierService } from '../notifications/notifier.service';
import type { SettingsService } from '../../common/settings/settings.service';
import { ReportsService } from './reports.service';
import { MediaService } from '../media/media.service';

const SHOP = '0196f2a0-0000-7000-8000-000000000001';
const DAY = 86_400_000;

describe('ReportsService (U-20a)', () => {
  let canReport: boolean;
  let recent: { createdAt: Date } | null;
  let reporters: number;
  let shopRow: { ownerId: string; status: string; name: string };
  let event: { id: string; title: string; userId: string } | null;
  const db = {
    localEvent: { findFirst: jest.fn(() => Promise.resolve(event)) },
    user: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ canReport })),
      findMany: jest.fn().mockResolvedValue([{ id: 'mgr' }]),
    },
    shop: {
      // First call: which shop the target belongs to; second: that shop's details.
      findUnique: jest.fn((args: { select: Record<string, boolean> }) =>
        Promise.resolve(args.select.id ? { id: SHOP } : shopRow),
      ),
    },
    report: {
      findFirst: jest.fn(() => Promise.resolve(recent)),
      create: jest.fn().mockResolvedValue({ id: 'r1' }),
      findMany: jest.fn(() =>
        Promise.resolve(Array.from({ length: reporters }, (_, i) => ({ reporterId: `u${i}` }))),
      ),
    },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const notifier = { notify: jest.fn() };
  const storage = { exists: jest.fn().mockResolvedValue(true) } as unknown as StorageService;
  const service = new ReportsService(
    prisma as unknown as PrismaService,
    { consume: jest.fn() } as unknown as RateLimitService,
    storage,
    notifier as unknown as NotifierService,
    { get: jest.fn().mockResolvedValue({}) } as unknown as SettingsService,
    new MediaService(
      storage,
      { consume: jest.fn() } as never,
      {} as never,
      {} as never,
      { add: () => Promise.resolve() } as never,
    ),
  );
  const report = () =>
    service.create('u9', { targetType: 'shop', targetId: SHOP, reason: 'fake_shop' });
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    canReport = true;
    recent = null;
    reporters = 1;
    shopRow = { ownerId: 'owner1', status: 'live', name: 'Rani' };
    event = { id: 'e1', title: 'Onam fair', userId: 'poster1' };
  });

  describe('events (U-33)', () => {
    const EVENT = '0196f2a0-0000-7000-8000-0000000000e1';
    const reportEvent = (by = 'u9') =>
      service.create(by, { targetType: 'event', targetId: EVENT, reason: 'misleading' });

    it('saves an event report without a shop, and never hides the event', async () => {
      await expect(reportEvent()).resolves.toMatchObject({ id: 'r1' });
      const [args] = db.report.create.mock.calls[0] as unknown as [{ data: object }];
      expect(args.data).toMatchObject({ shopId: null, targetType: 'event', targetId: 'e1' });
      // Nothing but a lookup touches the event: no write method exists on the mock.
      expect(db.shop.findUnique).not.toHaveBeenCalled();
    });

    it('alerts the managers once, at the 3rd different reporter', async () => {
      reporters = 3;
      await reportEvent();
      expect(notifier.notify).toHaveBeenCalledTimes(1);
      const [items] = notifier.notify.mock.calls[0] as unknown as [{ link: string }[]];
      expect(items[0]!.link).toBe('/moderation/events?event=e1');
    });

    it('one report per user per event; not your own; only live events', async () => {
      recent = { createdAt: new Date() };
      await expect(errorCode(reportEvent())).resolves.toBe(ErrorCode.ALREADY_REPORTED);
      recent = null;
      await expect(errorCode(reportEvent('poster1'))).resolves.toBe(ErrorCode.FORBIDDEN);
      event = null;
      await expect(errorCode(reportEvent())).resolves.toBe(ErrorCode.NOT_FOUND);
    });
  });

  it('thanks the user and does not alert managers for one or two reporters', async () => {
    reporters = 2;
    await expect(report()).resolves.toEqual({ id: 'r1', message: 'Thanks, our team will check.' });
    expect(notifier.notify).not.toHaveBeenCalled();
  });

  it('the 3rd different user alerts managers once, and the shop is not paused', async () => {
    reporters = 3;
    await report();
    expect(notifier.notify).toHaveBeenCalledWith([expect.objectContaining({ userId: 'mgr' })]);
  });

  it('one report per user per shop every 30 days', async () => {
    recent = { createdAt: new Date(Date.now() - 10 * DAY) };
    const error = await report().catch((e: AppError) => e);
    expect((error as AppError).code).toBe(ErrorCode.ALREADY_REPORTED);
    expect(((error as AppError).details as { retryAfter: number }).retryAfter).toBeGreaterThan(
      19 * 86_400,
    );
    expect(db.report.create).not.toHaveBeenCalled();
  });

  it('users who lost the report option, and owners about their own shop, are refused', async () => {
    canReport = false;
    await expect(errorCode(report())).resolves.toBe(ErrorCode.REPORTING_DISABLED);
    canReport = true;
    shopRow = { ...shopRow, ownerId: 'u9' };
    await expect(errorCode(report())).resolves.toBe(ErrorCode.FORBIDDEN);
  });

  it('a photo must be the reporter’s own upload', async () => {
    await expect(
      errorCode(
        service.create('u9', {
          targetType: 'shop',
          targetId: SHOP,
          reason: 'other',
          note: 'Fake place',
          photo: 'reports/u1/x.jpg',
        }),
      ),
    ).resolves.toBe(ErrorCode.MEDIA_INVALID);
  });
});
