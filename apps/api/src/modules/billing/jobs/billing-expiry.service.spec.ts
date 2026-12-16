import type { SettingsService } from '../../../common/settings/settings.service';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { billingChanges, pickPackage } from '../billing-facts';
import type { BillingSyncService, SyncResult } from '../billing-sync.service';
import { BillingExpiryService } from './billing-expiry.service';

const DAY = 86_400_000;
const NOW = new Date('2026-12-04T06:00:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

const PACKAGES = [
  { id: 'pk-free', code: 'free' },
  { id: 'pk-basic', code: 'basic' },
  { id: 'pk-premium', code: 'premium' },
  { id: 'pk-basic-del', code: 'basic_delivery' },
];

/** A subscription row as the facts query selects it. */
function sub(shopId: string, over: Record<string, unknown> = {}) {
  return {
    id: `sub-${shopId}`,
    shopId,
    kind: 'plan',
    status: 'active',
    razorpaySubscriptionId: 'rzp_1', // renews: gives the package to period end + grace
    currentPeriodEnd: at(10),
    graceUntil: null,
    cancelAtPeriodEnd: false,
    packageId: 'pk-basic',
    plan: { code: 'basic' },
    package: { includesAppointments: false, includesDelivery: false },
    ...over,
  };
}

/** A shop row whose stored billing matches a Basic subscription. */
const basicShop = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  planCode: 'basic',
  packageId: 'pk-basic',
  deliveryAddonUntil: null,
  appointmentsUntil: null,
  queuePacks: 0,
  ...over,
});

function setup(shops: ReturnType<typeof basicShop>[], subs: ReturnType<typeof sub>[]) {
  const prisma = {
    subscription: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn(({ where }: { where: { shopId: { in: string[] } } }) =>
        Promise.resolve(subs.filter((s) => where.shopId.in.includes(s.shopId))),
      ),
    },
    shop: { findMany: jest.fn().mockResolvedValue(shops) },
    package: { findMany: jest.fn().mockResolvedValue(PACKAGES) },
  };
  const result = (over: Partial<SyncResult> = {}): SyncResult => ({
    from: 'basic',
    to: 'free',
    packageFrom: null,
    packageTo: null,
    packageChanged: true,
    addonBefore: null,
    addonAfter: null,
    appointmentsBefore: null,
    appointmentsAfter: null,
    ...over,
  });
  const sync = { sync: jest.fn().mockResolvedValue(result()) };
  const settings = { get: jest.fn().mockResolvedValue({ graceDays: 3 }) };
  const job = new BillingExpiryService(
    prisma as unknown as PrismaService,
    sync as unknown as BillingSyncService,
    settings as unknown as SettingsService,
  );
  return { job, prisma, sync, settings };
}

describe('BillingExpiryService (S-04, audit: N+1)', () => {
  it('2,500 shops, none changed: 3 subscription queries and no sync at all', async () => {
    const shops = Array.from({ length: 2500 }, (_, i) => basicShop(`s${i}`));
    const { job, prisma, sync, settings } = setup(
      shops,
      shops.map((s) => sub(s.id)),
    );
    await expect(job.run(NOW)).resolves.toEqual({
      expired: 0,
      checked: 2500,
      synced: 0,
      changed: 0,
    });
    expect(prisma.subscription.findMany).toHaveBeenCalledTimes(3); // 1,000 shops per query
    expect(prisma.package.findMany).toHaveBeenCalledTimes(1);
    expect(settings.get).toHaveBeenCalledTimes(1);
    expect(sync.sync).not.toHaveBeenCalled();
  });

  it('syncs only the shops whose billing changed', async () => {
    const shops = [
      basicShop('renewing'), // paid, renews: nothing to do
      basicShop('in-grace'), // payment late but inside grace days: keeps Basic
      basicShop('grant-ended'), // manual grant ended yesterday: drops to Free
      basicShop('grace-over'), // grace days over: drops to Free
      basicShop('delivery-ended', { deliveryAddonUntil: at(-1) }), // stored Delivery date passed
      basicShop('wrong-package', { packageId: 'pk-premium' }), // stored package doesn't match
      basicShop('no-rows'), // paid plan stored, no giving rows left: Free
    ];
    const { job, sync } = setup(shops, [
      sub('renewing'),
      sub('in-grace', { status: 'past_due', currentPeriodEnd: at(-1) }), // grace to day +2
      sub('grant-ended', { razorpaySubscriptionId: null, currentPeriodEnd: at(-1) }),
      sub('grace-over', { status: 'past_due', currentPeriodEnd: at(-5) }), // grace ended day -2
      sub('delivery-ended'),
      sub('wrong-package'),
    ]);
    const out = await job.run(NOW);
    expect((sync.sync.mock.calls as [string][]).map(([shopId]) => shopId)).toEqual([
      'grant-ended',
      'grace-over',
      'delivery-ended',
      'wrong-package',
      'no-rows',
    ]);
    expect(out).toMatchObject({ checked: 7, synced: 5, changed: 5 });
    expect(sync.sync).toHaveBeenCalledWith('grant-ended', null, NOW);
  });

  it('a failed sync is logged and the others still run', async () => {
    const { job, sync } = setup(
      [basicShop('a'), basicShop('b')],
      [], // both have lapsed
    );
    sync.sync.mockRejectedValueOnce(new Error('db hiccup'));
    const out = await job.run(NOW);
    expect(sync.sync).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ synced: 2, changed: 1 });
  });

  it('no shops: no further queries', async () => {
    const { job, prisma, settings } = setup([], []);
    await job.run(NOW);
    expect(prisma.subscription.findMany).not.toHaveBeenCalled();
    expect(settings.get).not.toHaveBeenCalled();
  });
});

describe('billing-facts helpers', () => {
  it('pickPackage: the paying row\'s package, else the level\'s code, else Free', () => {
    expect(pickPackage(PACKAGES, 'pk-basic-del', 'basic')?.id).toBe('pk-basic-del');
    expect(pickPackage(PACKAGES, 'gone', 'premium')?.id).toBe('pk-premium');
    expect(pickPackage(PACKAGES, null, 'starter')?.id).toBe('pk-free');
    expect(pickPackage([], null, 'basic')).toBeNull();
  });

  it('billingChanges: plan, package and dates compared as sync does', () => {
    const stored = {
      planCode: 'basic' as const,
      packageId: 'pk-basic',
      deliveryAddonUntil: at(5),
      appointmentsUntil: null,
      queuePacks: 0,
    };
    const eff = {
      planCode: 'basic' as const,
      planSubscriptionId: 'x',
      packageId: 'pk-basic',
      deliveryAddonUntil: new Date(at(5).getTime()), // same time, other Date object
      appointmentsUntil: null,
      queuePacks: 0,
    };
    expect(billingChanges(stored, eff, 'pk-basic').any).toBe(false);
    expect(billingChanges(stored, { ...eff, deliveryAddonUntil: at(6) }, 'pk-basic')).toMatchObject({
      datesChanged: true,
      any: true,
    });
    expect(billingChanges(stored, eff, 'pk-premium').packageChanged).toBe(true);
    expect(billingChanges(stored, { ...eff, queuePacks: 2 }, 'pk-basic')).toMatchObject({
      queuePacksChanged: true,
      any: true,
    });
    expect(billingChanges(stored, { ...eff, planCode: 'free' }, null)).toMatchObject({
      planChanged: true,
      packageChanged: true,
    });
  });
});
