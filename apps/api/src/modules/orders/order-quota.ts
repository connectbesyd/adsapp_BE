import { HttpStatus } from '@nestjs/common';
import { ErrorCode, indiaMonthStart } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';

/** Orders that count against the monthly limit: everything but rejected and cancelled. */
export const COUNTED_ORDER_STATUSES = [
  'placed',
  'accepted',
  'preparing',
  'out_for_delivery',
  'delivered',
] as const;

/** The part of the shop's package the order limit needs. */
export interface OrderQuotaPackage {
  includesDelivery: boolean;
  maxOrdersMonthly: number;
}

/**
 * SHOP_ORDER_LIMIT once the shop has taken its package's `maxOrdersMonthly`
 * orders this India month (rejected and cancelled orders don't count, so a
 * shop isn't used up by orders it turned down). A package without Delivery
 * that still has Delivery on from another paid row (an upgrade's overlap) has
 * no monthly limit for those days. Takes a per-shop advisory lock, so two
 * orders at once can't both take the last one; call inside the transaction
 * that creates the order.
 */
export async function assertOrderRoom(
  tx: Prisma.TransactionClient,
  shop: { id: string; name: string; package: OrderQuotaPackage | null },
  now: Date,
): Promise<void> {
  const pkg = shop.package;
  if (!pkg?.includesDelivery) return;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`orders:${shop.id}`}, 0))`;
  const taken = await ordersThisMonth(tx, shop.id, now);
  if (taken < pkg.maxOrdersMonthly) return;
  throw new AppError(
    ErrorCode.SHOP_ORDER_LIMIT,
    `${shop.name} can't take more orders this month. Try again next month or order from another shop.`,
    HttpStatus.CONFLICT,
    { limit: pkg.maxOrdersMonthly },
  );
}

/** Orders that count against the limit this India month. */
export function ordersThisMonth(
  db: Pick<Prisma.TransactionClient, 'order'>,
  shopId: string,
  now: Date = new Date(),
): Promise<number> {
  return db.order.count({
    where: {
      shopId,
      status: { in: [...COUNTED_ORDER_STATUSES] },
      createdAt: { gte: indiaMonthStart(now) },
    },
  });
}
