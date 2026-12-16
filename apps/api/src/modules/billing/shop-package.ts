import {
  FREE_PACKAGE_LIMITS,
  type PackageLimits,
  type PlanCode,
  queueLimitWithPacks,
} from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../infra/prisma/prisma.service';

type Db = Pick<PrismaService, 'shop'> | Prisma.TransactionClient;

/** The package whose limits apply to a shop (A-09). */
export interface ShopPackage extends PackageLimits {
  code: string;
  name: string;
  /** The plan level: Free, starter (5 posts), Basic, Premium. */
  planCode: PlanCode;
  includesAppointments: boolean;
  includesDelivery: boolean;
  /** WhatsApp order alerts included each India month (S-25). */
  whatsappCreditsMonthly: number;
}

export const shopPackageSelect = {
  code: true,
  name: true,
  includesAppointments: true,
  includesDelivery: true,
  maxOffers: true,
  maxCoupons: true,
  maxBanners: true,
  maxStaff: true,
  maxShopVideos: true,
  maxAppointmentQueues: true,
  priorityRanking: true,
  notifyFollowers: true,
  allInsights: true,
  whatsappCreditsMonthly: true,
  maxItems: true,
  maxOrdersMonthly: true,
  premiumBadge: true,
  plan: { select: { code: true } },
} satisfies Prisma.PackageSelect;

type PackagePick = Prisma.PackageGetPayload<{ select: typeof shopPackageSelect }>;

/** Free (a listing only); also used when a shop has no package row. */
export const FREE_SHOP_PACKAGE: Readonly<ShopPackage> = {
  code: 'free',
  name: 'Free',
  planCode: 'free',
  includesAppointments: false,
  includesDelivery: false,
  whatsappCreditsMonthly: 0,
  ...FREE_PACKAGE_LIMITS,
};

/**
 * `queuePacks` (Shop.queuePacks) adds the extra queues the shop pays for to
 * the package's `maxAppointmentQueues`.
 */
export function toShopPackage(row: PackagePick | null | undefined, queuePacks = 0): ShopPackage {
  if (!row) return { ...FREE_SHOP_PACKAGE };
  const { plan, ...rest } = row;
  return {
    ...rest,
    maxAppointmentQueues: queueLimitWithPacks(rest, queuePacks),
    planCode: plan.code,
  };
}

/**
 * Limits and flags of the shop's package. `Shop.packageId` is set only by
 * billing (BillingSyncService); a shop without one is on Free. Every limit
 * check reads this, never the plan level.
 */
export async function shopPackage(db: Db, shopId: string): Promise<ShopPackage> {
  const shop = await db.shop.findUnique({
    where: { id: shopId },
    select: { queuePacks: true, package: { select: shopPackageSelect } },
  });
  return toShopPackage(shop?.package, shop?.queuePacks ?? 0);
}
