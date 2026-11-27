import type { MailService } from '../../infra/mail/mail.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { SettingsService } from '../../common/settings/settings.service';
import type { NotifierService } from '../notifications/notifier.service';
import { BillingSyncService, PLAN_LAPSED_REASON } from './billing-sync.service';

const DAY = 86_400_000;

describe('BillingSyncService (S-04, S-18)', () => {
  let shop: { planCode: string; deliveryAddonUntil: Date | null };
  let subs: Record<string, unknown>[];
  const db = {
    $queryRaw: jest.fn(),
    shop: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve(shop)),
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'Rani', ownerId: 'o1', owner: { email: null } }),
      update: jest.fn(),
    },
    subscription: { findMany: jest.fn(() => Promise.resolve(subs)) },
    offer: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    plan: { findUnique: jest.fn().mockResolvedValue({ maxStaff: 1 }) },
    shopStaff: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    activityLog: { create: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const notifier = { notify: jest.fn() };
  const service = new BillingSyncService(
    prisma as unknown as PrismaService,
    { get: jest.fn().mockResolvedValue({ graceDays: 3 }) } as unknown as SettingsService,
    notifier as unknown as NotifierService,
    { send: jest.fn() } as unknown as MailService,
  );
  const paid = (plan: string, days: number) => ({
    id: plan,
    kind: 'plan',
    status: 'active',
    razorpaySubscriptionId: null,
    currentPeriodEnd: new Date(Date.now() + days * DAY),
    graceUntil: null,
    cancelAtPeriodEnd: false,
    plan: { code: plan },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    shop = { planCode: 'free', deliveryAddonUntil: null };
    subs = [];
  });

  it('a paid plan moves the shop up, resumes offers paused by the lapse and tells the owner', async () => {
    subs = [paid('premium', 30)];
    await expect(service.sync('s1')).resolves.toMatchObject({ from: 'free', to: 'premium' });
    expect(db.shop.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { planCode: 'premium', deliveryAddonUntil: null },
    });
    expect(db.offer.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'paused',
          statusReason: PLAN_LAPSED_REASON,
        }) as unknown,
        data: { status: 'active', statusReason: null },
      }),
    );
    expect(db.shopStaff.findMany).toHaveBeenCalled(); // staff re-checked against the plan
    expect(db.activityLog.create).toHaveBeenCalled();
    expect(notifier.notify).toHaveBeenCalled();
  });

  it('a lapse drops to Free and pauses live offers (offers need a paid plan)', async () => {
    shop = { planCode: 'basic', deliveryAddonUntil: null };
    subs = [paid('basic', -1)];
    await expect(service.sync('s1')).resolves.toMatchObject({ from: 'basic', to: 'free' });
    expect(db.offer.updateMany).toHaveBeenCalledWith({
      where: { shopId: 's1', status: 'active' },
      data: { status: 'paused', statusReason: PLAN_LAPSED_REASON },
    });
  });

  it('nothing changed: no writes, no messages', async () => {
    shop = { planCode: 'basic', deliveryAddonUntil: null };
    subs = [paid('basic', 10)];
    await service.sync('s1');
    expect(db.shop.update).not.toHaveBeenCalled();
    expect(db.offer.updateMany).not.toHaveBeenCalled();
    expect(notifier.notify).not.toHaveBeenCalled();
  });
});
