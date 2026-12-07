import { HttpStatus } from '@nestjs/common';
import { ErrorCode, indiaMonth, planCreditsLeft, type WhatsappCredits } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { shopPackageSelect, toShopPackage } from '../billing/shop-package';

type Tx = Prisma.TransactionClient;
type Db = Pick<Tx, 'shop'>;

export type CreditSource = 'plan' | 'paid';

interface Balance {
  paidCredits: number;
  planMonth: string | null;
  planUsed: number;
}

/**
 * WhatsApp credits (S-25). One message = one credit. This month's package
 * allowance is used first (`Package.whatsappCreditsMonthly`, only while the
 * package's Delivery is active; counted per India calendar month, unused ones
 * lapse), then bought credits (never expire). Every change locks the shop's
 * `shop_whatsapp` row and writes a `WhatsappCreditEntry`; the paid balance
 * never goes below 0 (DB check).
 */

/** The shop's monthly package allowance now: 0 without active Delivery. */
export async function planAllowance(db: Db, shopId: string, now: Date): Promise<number> {
  const shop = await db.shop.findUnique({
    where: { id: shopId },
    select: { deliveryAddonUntil: true, package: { select: shopPackageSelect } },
  });
  if (!shop?.deliveryAddonUntil || shop.deliveryAddonUntil <= now) return 0;
  return toShopPackage(shop.package).whatsappCreditsMonthly;
}

export function creditsView(allowance: number, balance: Balance, now: Date): WhatsappCredits {
  const month = indiaMonth(now);
  const planUsed = balance.planMonth === month ? balance.planUsed : 0;
  const planLeft = planCreditsLeft(allowance, balance.planMonth, balance.planUsed, now);
  return {
    planAllowance: allowance,
    planUsed,
    planLeft,
    paid: balance.paidCredits,
    total: planLeft + balance.paidCredits,
    month,
  };
}

/** Locks the shop's row, creating it on first use. */
export async function lockBalance(tx: Tx, shopId: string): Promise<Balance> {
  await tx.$executeRaw`
    INSERT INTO shop_whatsapp (shop_id, updated_at) VALUES (${shopId}::uuid, now())
    ON CONFLICT (shop_id) DO NOTHING`;
  const [row] = await tx.$queryRaw<
    { paid_credits: number; plan_month: string | null; plan_used: number }[]
  >`SELECT paid_credits, plan_month, plan_used FROM shop_whatsapp
    WHERE shop_id = ${shopId}::uuid FOR UPDATE`;
  return { paidCredits: row!.paid_credits, planMonth: row!.plan_month, planUsed: row!.plan_used };
}

export interface TakenCredit {
  source: CreditSource;
  /** India month of a package credit (null for bought ones). */
  month: string | null;
  /** Credits left after this one (package + bought). */
  left: number;
}

/** Takes one credit for a message; null when none is left. */
export async function takeCredit(
  tx: Tx,
  shopId: string,
  ref: { orderId: string | null; messageId: string },
  now: Date,
): Promise<TakenCredit | null> {
  const balance = await lockBalance(tx, shopId);
  const allowance = await planAllowance(tx, shopId, now);
  const month = indiaMonth(now);
  const used = balance.planMonth === month ? balance.planUsed : 0;

  if (used < allowance) {
    await tx.shopWhatsapp.update({
      where: { shopId },
      data: { planMonth: month, planUsed: used + 1 },
    });
    await tx.whatsappCreditEntry.create({
      data: {
        shopId,
        kind: 'message',
        source: 'plan',
        credits: -1,
        paidBalanceAfter: balance.paidCredits,
        ...ref,
      },
    });
    return { source: 'plan', month, left: allowance - used - 1 + balance.paidCredits };
  }
  if (balance.paidCredits > 0) {
    const after = balance.paidCredits - 1;
    await tx.shopWhatsapp.update({ where: { shopId }, data: { paidCredits: after } });
    await tx.whatsappCreditEntry.create({
      data: {
        shopId,
        kind: 'message',
        source: 'paid',
        credits: -1,
        paidBalanceAfter: after,
        ...ref,
      },
    });
    return { source: 'paid', month: null, left: after };
  }
  return null;
}

/**
 * Gives a failed message's credit back. A package credit comes back only in
 * the month it was taken (the next month starts with a full allowance anyway).
 * Returns whether a credit came back.
 */
export async function refundCredit(
  tx: Tx,
  message: {
    id: string;
    shopId: string;
    orderId: string | null;
    creditSource: CreditSource | null;
    creditMonth: string | null;
  },
  now: Date,
): Promise<boolean> {
  if (!message.creditSource) return false;
  const balance = await lockBalance(tx, message.shopId);
  const ref = { orderId: message.orderId, messageId: message.id };

  if (message.creditSource === 'plan') {
    const month = indiaMonth(now);
    if (message.creditMonth !== month || balance.planMonth !== month || balance.planUsed <= 0) {
      return false;
    }
    await tx.shopWhatsapp.update({
      where: { shopId: message.shopId },
      data: { planUsed: balance.planUsed - 1 },
    });
    await tx.whatsappCreditEntry.create({
      data: {
        shopId: message.shopId,
        kind: 'refund',
        source: 'plan',
        credits: 1,
        paidBalanceAfter: balance.paidCredits,
        ...ref,
      },
    });
    return true;
  }
  const after = balance.paidCredits + 1;
  await tx.shopWhatsapp.update({ where: { shopId: message.shopId }, data: { paidCredits: after } });
  await tx.whatsappCreditEntry.create({
    data: {
      shopId: message.shopId,
      kind: 'refund',
      source: 'paid',
      credits: 1,
      paidBalanceAfter: after,
      ...ref,
    },
  });
  return true;
}

/**
 * Adds (or, for an admin adjustment, takes) bought credits. Taking more than
 * the shop has is refused. Returns the paid balance after.
 */
export async function addPaidCredits(
  tx: Tx,
  shopId: string,
  credits: number,
  entry: {
    kind: 'recharge' | 'adjustment';
    paymentId?: string | null;
    actorId?: string | null;
    note?: string | null;
  },
): Promise<number> {
  const balance = await lockBalance(tx, shopId);
  const after = balance.paidCredits + credits;
  if (after < 0) {
    throw new AppError(
      ErrorCode.VALIDATION_FAILED,
      `The shop has only ${balance.paidCredits} bought credits.`,
      HttpStatus.BAD_REQUEST,
      { issues: [{ path: 'credits', message: `At most ${balance.paidCredits} can be taken` }] },
    );
  }
  await tx.shopWhatsapp.update({ where: { shopId }, data: { paidCredits: after } });
  await tx.whatsappCreditEntry.create({
    data: {
      shopId,
      kind: entry.kind,
      source: 'paid',
      credits,
      paidBalanceAfter: after,
      paymentId: entry.paymentId ?? null,
      actorId: entry.actorId ?? null,
      note: entry.note ?? null,
    },
  });
  return after;
}
