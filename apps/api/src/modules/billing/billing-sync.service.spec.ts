import type { MailService } from '../../infra/mail/mail.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { SettingsService } from '../../common/settings/settings.service';
import type { NotifierService } from '../notifications/notifier.service';
import { BillingSyncService, PLAN_LAPSED_REASON } from './billing-sync.service';

const DAY = 86_400_000;

describe('BillingSyncService (S-04, S-18)', () => {
  let shop: {
    planCode: string;
    packageId?: string | null;
    deliveryAddonUntil: Date | null;
    appointmentsUntil?: Date | null;
    queuePacks?: number;
  };
  let subs: Record<string, unknown>[];
  const db = {
    $queryRaw: jest.fn(),
    shop: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve({ queuePacks: 0, ...shop })),
      findUnique: jest
        .fn()
        .mockResolvedValue({ name: 'Rani', ownerId: 'o1', owner: { email: null } }),
      update: jest.fn(),
    },
    subscription: { findMany: jest.fn(() => Promise.resolve(subs)) },
    offer: { updateMany: jest.fn().mockResolvedValue({ count: 2 }) },
    // Package rows: by id (the paying row's package) or by code (rows made before packages).
    package: {
      findMany: jest.fn(
        ({ where }: { where: { OR: ({ id: string } | { code: { in: string[] } })[] } }) =>
          Promise.resolve(
            where.OR.flatMap((c) =>
              'id' in c
                ? [{ id: c.id, name: `Package ${c.id}`, code: `code-${c.id}` }]
                : c.code.in.map((code) => ({ id: `pk-${code}`, name: code, code })),
            ),
          ),
      ),
    },
    shopStaff: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
    appointmentQueue: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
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
      data: {
        planCode: 'premium',
        packageId: 'pk-premium',
        deliveryAddonUntil: null,
        appointmentsUntil: null,
        queuePacks: 0,
      },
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
    shop = { planCode: 'basic', packageId: 'pk-basic', deliveryAddonUntil: null };
    subs = [paid('basic', -1)];
    await expect(service.sync('s1')).resolves.toMatchObject({ from: 'basic', to: 'free' });
    expect(db.offer.updateMany).toHaveBeenCalledWith({
      where: { shopId: 's1', status: 'active' },
      data: { status: 'paused', statusReason: PLAN_LAPSED_REASON },
    });
    expect(db.shop.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ packageId: 'pk-free' }) as unknown,
      }),
    );
  });

  it('nothing changed: no writes, no messages', async () => {
    shop = { planCode: 'basic', packageId: 'pk-basic', deliveryAddonUntil: null };
    subs = [paid('basic', 10)];
    await service.sync('s1');
    expect(db.shop.update).not.toHaveBeenCalled();
    expect(db.offer.updateMany).not.toHaveBeenCalled();
    expect(notifier.notify).not.toHaveBeenCalled();
  });

  it('a package with Appointments and Delivery sets both dates and tells the owner', async () => {
    const sub = {
      ...paid('basic', 30),
      packageId: 'pkg',
      package: { includesAppointments: true, includesDelivery: true },
    };
    subs = [sub];
    const r = await service.sync('s1');
    expect(r.appointmentsAfter).toEqual(sub.currentPeriodEnd);
    expect(db.shop.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: {
        planCode: 'basic',
        packageId: 'pkg',
        deliveryAddonUntil: sub.currentPeriodEnd,
        appointmentsUntil: sub.currentPeriodEnd,
        queuePacks: 0,
      },
    });
    const [[sent]] = notifier.notify.mock.calls as [[{ title: string }[]]];
    const titles = sent.map((m) => m.title);
    expect(titles).toEqual(
      expect.arrayContaining(['Delivery active', 'Appointments active']) as unknown,
    );
  });

  it('switching to a package without Appointments ends it (tokens given out stay)', async () => {
    shop = {
      planCode: 'basic',
      packageId: 'a',
      deliveryAddonUntil: null,
      appointmentsUntil: new Date(Date.now() + DAY),
    };
    subs = [
      {
        ...paid('basic', 30),
        packageId: 'b',
        package: { includesAppointments: false, includesDelivery: false },
      },
    ];
    const r = await service.sync('s1');
    expect(r.appointmentsAfter).toBeNull();
    const [[sent]] = notifier.notify.mock.calls as [[{ title: string }[]]];
    const titles = sent.map((m) => m.title);
    expect(titles).toContain('Appointments ended');
  });

  it('a switch to another package of the same level sets the package and re-checks staff', async () => {
    shop = { planCode: 'basic', packageId: 'basic-pkg', deliveryAddonUntil: null };
    subs = [
      {
        ...paid('basic', 30),
        packageId: 'basic-appt',
        package: { includesAppointments: true, includesDelivery: false },
      },
    ];
    const r = await service.sync('s1');
    expect(r).toMatchObject({ from: 'basic', to: 'basic', packageTo: 'Package basic-appt' });
    expect(db.shop.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ packageId: 'basic-appt' }) as unknown,
      }),
    );
    expect(db.shopStaff.findMany).toHaveBeenCalled(); // the new package's staff limit applies
    expect(db.appointmentQueue.findMany).toHaveBeenCalled(); // and its appointment-queue limit
    expect(db.offer.updateMany).not.toHaveBeenCalled(); // same level: offers untouched
    expect(db.activityLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'shop.package_change' }) as unknown,
      }),
    );
    const [[sent]] = notifier.notify.mock.calls as [[{ title: string }[]]];
    expect(sent.map((m) => m.title)).toContain('Package basic-appt package active');
  });
});
