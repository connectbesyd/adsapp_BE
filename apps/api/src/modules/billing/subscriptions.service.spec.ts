import { type BillingOverview, ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { BillingSyncService } from './billing-sync.service';
import type { RazorpayClient } from './razorpay.client';
import type { SubscriptionEventsService } from './subscription-events.service';
import { SubscriptionsService } from './subscriptions.service';

describe('SubscriptionsService.cancel (S-04): the plan and the Delivery add-on are separate', () => {
  const prisma = { subscription: { findMany: jest.fn(), update: jest.fn() } };
  const razorpay = { cancelSubscription: jest.fn() };
  const sync = { sync: jest.fn() };
  const service = new SubscriptionsService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    {} as SettingsService,
    {} as SubscriptionEventsService,
    sync as unknown as BillingSyncService,
  );
  const overview = {} as BillingOverview;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(service, 'overview').mockResolvedValue(overview);
  });

  it('cancelling the plan leaves the Delivery add-on renewing', async () => {
    prisma.subscription.findMany.mockResolvedValue([
      { id: 'p1', razorpaySubscriptionId: 'sub_plan' },
    ]);
    await expect(service.cancel('s1', 'plan')).resolves.toBe(overview);
    const [query] = prisma.subscription.findMany.mock.calls[0] as unknown[];
    expect(query).toMatchObject({ where: { shopId: 's1', kind: 'plan' } });
    expect(razorpay.cancelSubscription).toHaveBeenCalledTimes(1);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith('sub_plan', true);
    expect(prisma.subscription.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { cancelAtPeriodEnd: true },
    });
    expect(sync.sync).toHaveBeenCalledWith('s1');
  });

  it('cancelling the add-on leaves the plan renewing', async () => {
    prisma.subscription.findMany.mockResolvedValue([
      { id: 'a1', razorpaySubscriptionId: 'sub_addon' },
    ]);
    await service.cancel('s1', 'delivery_addon');
    const [query] = prisma.subscription.findMany.mock.calls[0] as unknown[];
    expect(query).toMatchObject({ where: { kind: 'delivery_addon' } });
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith('sub_addon', true);
  });

  it('says so when there is nothing of that kind to cancel', async () => {
    prisma.subscription.findMany.mockResolvedValue([]);
    await expect(service.cancel('s1', 'plan').catch((e: AppError) => e.code)).resolves.toBe(
      ErrorCode.NO_SUBSCRIPTION,
    );
    expect(razorpay.cancelSubscription).not.toHaveBeenCalled();
  });
});
