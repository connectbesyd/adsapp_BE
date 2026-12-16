import type { PlanCode } from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { EffectiveBilling, SubscriptionFacts } from './billing-rules';

type Db = Prisma.TransactionClient | PrismaService;

/** Subscription rows that may give a plan or an add-on now (pending and expired give nothing). */
const GIVING: Prisma.SubscriptionWhereInput = {
  status: { in: ['active', 'past_due', 'cancelled'] },
};

const factsSelect = {
  id: true,
  shopId: true,
  kind: true,
  status: true,
  razorpaySubscriptionId: true,
  currentPeriodEnd: true,
  graceUntil: true,
  cancelAtPeriodEnd: true,
  packageId: true,
  queuePacks: true,
  plan: { select: { code: true } },
  package: { select: { includesAppointments: true, includesDelivery: true } },
} satisfies Prisma.SubscriptionSelect;

type FactsRow = Prisma.SubscriptionGetPayload<{ select: typeof factsSelect }>;

function toFacts({ plan, package: pkg, shopId: _shop, ...r }: FactsRow): SubscriptionFacts {
  return {
    ...r,
    planCode: plan?.code ?? null,
    includesAppointments: pkg?.includesAppointments ?? false,
    includesDelivery: pkg?.includesDelivery ?? false,
  };
}

/** The shop's subscriptions that may give a plan or the add-on now. */
export async function subscriptionFacts(db: Db, shopId: string): Promise<SubscriptionFacts[]> {
  const rows = await db.subscription.findMany({
    where: { shopId, ...GIVING },
    select: factsSelect,
  });
  return rows.map(toFacts);
}

/** The same for many shops in one query (the expiry job's check), by shop id. */
export async function subscriptionFactsByShop(
  db: Db,
  shopIds: string[],
): Promise<Map<string, SubscriptionFacts[]>> {
  const rows = await db.subscription.findMany({
    where: { shopId: { in: shopIds }, ...GIVING },
    select: factsSelect,
  });
  const byShop = new Map<string, SubscriptionFacts[]>();
  for (const row of rows) {
    const list = byShop.get(row.shopId) ?? [];
    list.push(toFacts(row));
    byShop.set(row.shopId, list);
  }
  return byShop;
}

/**
 * The package row a shop is on: the paying row's package, else (rows made
 * before packages) the package whose code is the level's code, else Free.
 */
export function pickPackage<P extends { id: string; code: string }>(
  packages: readonly P[],
  packageId: string | null,
  planCode: PlanCode,
): P | null {
  return (
    (packageId ? packages.find((p) => p.id === packageId) : undefined) ??
    packages.find((p) => p.code === planCode) ??
    packages.find((p) => p.code === 'free') ??
    null
  );
}

/** `pickPackage` from the database: one query for the candidates. */
export async function packageFor(
  db: Db,
  packageId: string | null,
  planCode: PlanCode,
): Promise<{ id: string; name: string; code: string } | null> {
  const candidates = await db.package.findMany({
    where: {
      OR: [...(packageId ? [{ id: packageId }] : []), { code: { in: [planCode, 'free'] } }],
    },
    select: { id: true, name: true, code: true },
  });
  return pickPackage(candidates, packageId, planCode);
}

/** What the shop row stores of its billing (set only by BillingSyncService.sync). */
export interface StoredBilling {
  planCode: PlanCode;
  packageId: string | null;
  deliveryAddonUntil: Date | null;
  appointmentsUntil: Date | null;
  queuePacks: number;
}

/**
 * What a sync would change on the shop row. The one comparison both `sync`
 * and the expiry job's bulk check use, so they can't disagree.
 */
export function billingChanges(
  shop: StoredBilling,
  eff: EffectiveBilling,
  packageId: string | null,
): {
  planChanged: boolean;
  packageChanged: boolean;
  datesChanged: boolean;
  queuePacksChanged: boolean;
  any: boolean;
} {
  const planChanged = eff.planCode !== shop.planCode;
  const packageChanged = packageId !== shop.packageId;
  const queuePacksChanged = eff.queuePacks !== shop.queuePacks;
  const datesChanged =
    !sameTime(eff.deliveryAddonUntil, shop.deliveryAddonUntil) ||
    !sameTime(eff.appointmentsUntil, shop.appointmentsUntil);
  return {
    planChanged,
    packageChanged,
    datesChanged,
    queuePacksChanged,
    any: planChanged || packageChanged || datesChanged || queuePacksChanged,
  };
}

function sameTime(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}
