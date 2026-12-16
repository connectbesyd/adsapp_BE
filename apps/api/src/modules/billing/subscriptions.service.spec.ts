import { type BillingOverview, ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { BillingSyncService } from './billing-sync.service';
import type { CheckoutService } from './checkout.service';
import type { RazorpayClient } from './razorpay.client';
import type { RemoteCancelService } from './remote-cancel.service';
import type { SubscriptionEventsService } from './subscription-events.service';
import { SubscriptionsService } from './subscriptions.service';

const DAY = 86_400_000;

describe('SubscriptionsService.cancel (S-04): the plan and the Delivery add-on are separate', () => {
  const prisma = { subscription: { findMany: jest.fn(), update: jest.fn() } };
  const razorpay = { cancelSubscription: jest.fn() };
  const sync = { sync: jest.fn() };
  const remoteCancel = { cancel: jest.fn().mockResolvedValue(true) };
  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    {} as SettingsService,
    {} as SubscriptionEventsService,
    sync as unknown as BillingSyncService,
    {} as CheckoutService,
    remoteCancel as unknown as RemoteCancelService,
  );
  /** First findMany: scheduled packages (plan only); second: renewing rows. */
  const rows = (scheduled: unknown[], renewing: unknown[]) =>
    prisma.subscription.findMany.mockResolvedValueOnce(scheduled).mockResolvedValueOnce(renewing);
  const overview = {} as BillingOverview;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(service, 'overview').mockResolvedValue(overview);
  });

  it('cancelling the plan leaves the Delivery add-on renewing', async () => {
    rows([], [{ id: 'p1', razorpaySubscriptionId: 'sub_plan' }]);
    await expect(service.cancel('s1')).resolves.toBe(overview);
    const [query] = prisma.subscription.findMany.mock.calls[1] as unknown[];
    expect(query).toMatchObject({ where: { shopId: 's1', kind: 'plan' } });
    expect(razorpay.cancelSubscription).toHaveBeenCalledTimes(1);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith('sub_plan', true);
    expect(prisma.subscription.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { cancelAtPeriodEnd: true },
    });
    expect(sync.sync).toHaveBeenCalledWith('s1');
  });

  it('says so when there is nothing to cancel', async () => {
    rows([], []);
    await expect(service.cancel('s1').catch((e: AppError) => e.code)).resolves.toBe(
      ErrorCode.NO_SUBSCRIPTION,
    );
    expect(razorpay.cancelSubscription).not.toHaveBeenCalled();
  });

  it('also stops a package scheduled to start later, so nothing more is charged (B4)', async () => {
    rows(
      [{ id: 'sch', razorpaySubscriptionId: 'sub_sch' }],
      [{ id: 'p1', razorpaySubscriptionId: 'sub_plan' }],
    );
    await service.cancel('s1');
    const [query] = prisma.subscription.findMany.mock.calls[0] as unknown[];
    expect(query).toMatchObject({ where: { shopId: 's1', kind: 'plan', status: 'pending' } });
    expect(prisma.subscription.update).toHaveBeenCalledWith({
      where: { id: 'sch' },
      data: { status: 'cancelled', cancelledAt: expect.any(Date) as unknown },
    });
    expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_sch', false);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith('sub_plan', true);
  });

  it('a scheduled package alone (the current one already ending) can be cancelled', async () => {
    rows([{ id: 'sch', razorpaySubscriptionId: 'sub_sch' }], []);
    await expect(service.cancel('s1')).resolves.toBe(overview);
    expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_sch', false);
  });
});

describe('SubscriptionsService.subscribe (S-04): one package per shop', () => {
  const pkg = (over: Record<string, unknown> = {}) => ({
    id: 'pkg_ba',
    code: 'basic_appointments',
    name: 'Basic + Appointments',
    planId: 'plan_basic',
    includesAppointments: true,
    includesDelivery: false,
    priceMonthly: 49_900,
    maxAppointmentQueues: 5,
    razorpayPlanId: 'plan_rzp',
    isActive: true,
    plan: { code: 'basic' },
    ...over,
  });
  /** A current plan row as subscriptionFacts reads it. */
  const current = (over: Record<string, unknown> = {}) => ({
    id: 'cur',
    kind: 'plan',
    status: 'active',
    razorpaySubscriptionId: 'sub_cur',
    currentPeriodEnd: new Date(Date.now() + 10 * DAY),
    graceUntil: null,
    cancelAtPeriodEnd: false,
    packageId: 'pkg_ba',
    plan: { code: 'basic' },
    package: { includesAppointments: true, includesDelivery: false },
    ...over,
  });
  const prisma = {
    shop: { findUniqueOrThrow: jest.fn().mockResolvedValue({ status: 'live' }) },
    package: { findUnique: jest.fn() },
    subscription: { findMany: jest.fn(), findFirst: jest.fn() },
  };
  const razorpay = { enabled: true };
  const checkout = {
    locked: jest.fn((_shopId: string, fn: () => Promise<unknown>) => fn()),
    start: jest.fn().mockResolvedValue({ razorpaySubscriptionId: 'sub_new' }),
    razorpayPlanWithPacks: jest.fn().mockResolvedValue('plan_rzp'),
  };
  const settings = { graceDays: 3, queuePackPriceMonthly: 20_000 };
  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    { get: jest.fn(() => Promise.resolve(settings)) } as unknown as SettingsService,
    {} as SubscriptionEventsService,
    { sync: jest.fn() } as unknown as BillingSyncService,
    checkout as unknown as CheckoutService,
    {} as RemoteCancelService,
  );
  const code = (p: Promise<unknown>) => p.then(() => 'ok').catch((e: AppError) => e.code);
  const startInput = () =>
    (checkout.start.mock.calls[0] as unknown[])[1] as {
      startAt?: Date;
      amount: number;
      queuePacks: number;
    };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.subscription.findMany.mockResolvedValue([]);
    prisma.subscription.findFirst.mockResolvedValue(null);
  });

  it('starts one subscription for the package, at its price incl. GST, inside the shop lock (B1)', async () => {
    prisma.package.findUnique.mockResolvedValue(pkg());
    await expect(service.subscribe('s1', 'basic_appointments')).resolves.toMatchObject({
      razorpaySubscriptionId: 'sub_new',
    });
    expect(checkout.locked).toHaveBeenCalledWith('s1', expect.any(Function));
    expect(checkout.start).toHaveBeenCalledWith(
      's1',
      expect.objectContaining({
        planId: 'plan_basic',
        packageId: 'pkg_ba',
        amount: 58_882,
        razorpayPlanId: 'plan_rzp',
      }),
    );
    expect(startInput().startAt).toBeUndefined();
  });

  it('refuses Free, packages without a price and packages off sale', async () => {
    prisma.package.findUnique.mockResolvedValue(pkg({ plan: { code: 'free' } }));
    await expect(code(service.subscribe('s1', 'free'))).resolves.toBe(ErrorCode.PLAN_UNAVAILABLE);
    prisma.package.findUnique.mockResolvedValue(pkg({ priceMonthly: 0 }));
    await expect(code(service.subscribe('s1', 'x'))).resolves.toBe(ErrorCode.PLAN_UNAVAILABLE);
    prisma.package.findUnique.mockResolvedValue(pkg({ isActive: false }));
    await expect(code(service.subscribe('s1', 'x'))).resolves.toBe(ErrorCode.PLAN_UNAVAILABLE);
    prisma.package.findUnique.mockResolvedValue(null);
    await expect(code(service.subscribe('s1', 'nope'))).resolves.toBe(ErrorCode.PLAN_UNAVAILABLE);
    expect(checkout.start).not.toHaveBeenCalled();
  });

  it('with payments off, a bad package is still PLAN_UNAVAILABLE; only a valid one is 503 (TEST-14)', async () => {
    razorpay.enabled = false;
    try {
      prisma.package.findUnique.mockResolvedValue(null);
      await expect(code(service.subscribe('s1', 'nope'))).resolves.toBe(ErrorCode.PLAN_UNAVAILABLE);
      prisma.package.findUnique.mockResolvedValue(pkg());
      await expect(code(service.subscribe('s1', 'basic'))).resolves.toBe(
        ErrorCode.PAYMENTS_UNAVAILABLE,
      );
    } finally {
      razorpay.enabled = true;
    }
  });

  it('the same renewing package again is ALREADY_SUBSCRIBED', async () => {
    prisma.package.findUnique.mockResolvedValue(pkg());
    prisma.subscription.findMany.mockResolvedValue([current()]);
    await expect(code(service.subscribe('s1', 'basic_appointments'))).resolves.toBe(
      ErrorCode.ALREADY_SUBSCRIBED,
    );
  });

  it('a package already scheduled to start is ALREADY_SUBSCRIBED', async () => {
    prisma.package.findUnique.mockResolvedValue(pkg({ id: 'pkg_b', code: 'basic' }));
    prisma.subscription.findFirst.mockResolvedValue({ startsAt: new Date(Date.now() + 9 * DAY) });
    await expect(code(service.subscribe('s1', 'basic'))).resolves.toBe(
      ErrorCode.ALREADY_SUBSCRIBED,
    );
    expect(checkout.start).not.toHaveBeenCalled();
  });

  it('resuming the package that is set to end starts when it ends', async () => {
    const end = new Date(Date.now() + 10 * DAY);
    prisma.package.findUnique.mockResolvedValue(pkg());
    prisma.subscription.findMany.mockResolvedValue([
      current({ cancelAtPeriodEnd: true, currentPeriodEnd: end }),
    ]);
    await service.subscribe('s1', 'basic_appointments');
    expect(startInput().startAt).toEqual(end);
  });

  it('a lower package starts when the paid month of the current one ends (B3)', async () => {
    const end = new Date(Date.now() + 10 * DAY);
    prisma.package.findUnique.mockResolvedValue(
      pkg({ id: 'pkg_b', code: 'basic', includesAppointments: false }),
    );
    prisma.subscription.findMany.mockResolvedValue([current({ currentPeriodEnd: end })]);
    await service.subscribe('s1', 'basic');
    expect(startInput().startAt).toEqual(end);
  });

  it('a higher package starts at once', async () => {
    prisma.package.findUnique.mockResolvedValue(
      pkg({ id: 'pkg_p', code: 'premium', plan: { code: 'premium' }, includesAppointments: false }),
    );
    prisma.subscription.findMany.mockResolvedValue([current()]);
    await service.subscribe('s1', 'premium');
    expect(startInput().startAt).toBeUndefined();
  });

  it('extra queue packs add their price to the month, read on the server (14 Dec 2026)', async () => {
    prisma.package.findUnique.mockResolvedValue(pkg());
    await service.subscribe('s1', 'basic_appointments', 2);
    // (₹499 + 2 × ₹200) + 18% GST
    expect(startInput()).toMatchObject({ amount: 106_082, queuePacks: 2 });
    expect(checkout.razorpayPlanWithPacks).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'pkg_ba' }),
      2,
      106_082,
    );
  });

  it('refuses packs without Appointments, past 20 queues, or while packs have no price', async () => {
    prisma.package.findUnique.mockResolvedValue(pkg({ includesAppointments: false }));
    await expect(code(service.subscribe('s1', 'basic', 1))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    // Premium + Appointments already has 20: no room for more.
    prisma.package.findUnique.mockResolvedValue(pkg({ maxAppointmentQueues: 20 }));
    await expect(code(service.subscribe('s1', 'premium_appointments', 1))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    prisma.package.findUnique.mockResolvedValue(pkg());
    settings.queuePackPriceMonthly = 0;
    try {
      await expect(code(service.subscribe('s1', 'basic_appointments', 1))).resolves.toBe(
        ErrorCode.PLAN_UNAVAILABLE,
      );
    } finally {
      settings.queuePackPriceMonthly = 20_000;
    }
    expect(checkout.start).not.toHaveBeenCalled();
  });

  it('the same package with more packs starts at once; with fewer, when the month ends', async () => {
    const end = new Date(Date.now() + 10 * DAY);
    prisma.package.findUnique.mockResolvedValue(pkg());
    prisma.subscription.findMany.mockResolvedValue([
      current({ queuePacks: 1, currentPeriodEnd: end }),
    ]);
    await service.subscribe('s1', 'basic_appointments', 2);
    expect(startInput().startAt).toBeUndefined();
    checkout.start.mockClear();
    await service.subscribe('s1', 'basic_appointments', 0);
    expect(startInput().startAt).toEqual(end);
    checkout.start.mockClear();
    await expect(code(service.subscribe('s1', 'basic_appointments', 1))).resolves.toBe(
      ErrorCode.ALREADY_SUBSCRIBED,
    );
  });
});
