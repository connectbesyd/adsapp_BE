import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ACTIVE_ORDER_STATUSES,
  addDaysToDate,
  canMoveOrder,
  ErrorCode,
  formatRupees,
  indiaDayStart,
  ORDER_TRANSITIONS,
  type OrderStatus,
  type ShopOrder,
  type ShopOrderPage,
  type shopOrderQuerySchema,
  type updateOrderStatusSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { orderDetailInclude, orderListInclude, toShopOrder, toShopSummary } from './order.mapper';

type Query = z.output<typeof shopOrderQuerySchema>;
type Move = z.output<typeof updateOrderStatusSchema>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Order not found.', HttpStatus.NOT_FOUND);

/** What the customer is told at each step. */
const CUSTOMER_MESSAGE: Record<Exclude<OrderStatus, 'placed'>, (shop: string) => string> = {
  accepted: (shop) => `${shop} accepted your order.`,
  preparing: (shop) => `${shop} is preparing your order.`,
  out_for_delivery: () => 'Your order is on the way.',
  delivered: () => 'Your order was delivered. Enjoy!',
  rejected: (shop) => `${shop} couldn't take your order`,
  cancelled: (shop) => `${shop} cancelled your order`,
};

const TITLE: Record<Exclude<OrderStatus, 'placed'>, string> = {
  accepted: 'accepted',
  preparing: 'being prepared',
  out_for_delivery: 'on the way',
  delivered: 'delivered',
  rejected: 'declined',
  cancelled: 'cancelled',
};

/**
 * Orders from the shop's side (S-11, S-12): the board with filters, the order
 * detail with the customer's name and phone (only the shop that got the
 * order sees them, rule 13) and the status buttons. Status moves only
 * forward (ORDER_TRANSITIONS); each move is one conditional update, writes a
 * timeline event and an activity-log entry, and tells the customer.
 */
@Injectable()
export class ShopOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
  ) {}

  async list(shopId: string, q: Query): Promise<ShopOrderPage> {
    const where: Prisma.OrderWhereInput = {
      shopId,
      ...(q.status === 'active'
        ? { status: { in: [...ACTIVE_ORDER_STATUSES] } }
        : q.status === 'in_progress'
          ? { status: { in: ACTIVE_ORDER_STATUSES.filter((st) => st !== 'placed') } }
          : q.status !== 'all' && { status: q.status }),
      ...((q.from || q.to) && {
        createdAt: {
          ...(q.from && { gte: indiaDayStart(q.from) }),
          ...(q.to && { lt: indiaDayStart(addDaysToDate(q.to, 1)) }),
        },
      }),
    };
    const [rows, placed, active] = await Promise.all([
      this.prisma.order.findMany({
        where: { ...where, ...(q.cursor && { id: { lt: q.cursor } }) },
        orderBy: { id: 'desc' },
        take: q.limit + 1,
        include: orderListInclude,
      }),
      this.prisma.order.count({ where: { shopId, status: 'placed' } }),
      this.prisma.order.count({ where: { shopId, status: { in: [...ACTIVE_ORDER_STATUSES] } } }),
    ]);
    const page = rows.slice(0, q.limit);
    return {
      orders: page.map(toShopSummary),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
      counts: { placed, active },
    };
  }

  async get(shopId: string, orderId: string): Promise<ShopOrder> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, shopId },
      include: orderDetailInclude,
    });
    if (!order) throw notFound();
    return toShopOrder(order);
  }

  async move(shopId: string, actorId: string, orderId: string, input: Move): Promise<ShopOrder> {
    const to = input.status;
    const reason = input.reason ?? null;
    const order = await this.prisma.$transaction(async (tx) => {
      const current = await tx.order.findFirst({
        where: { id: orderId, shopId },
        select: { status: true },
      });
      if (!current) throw notFound();
      if (!canMoveOrder(current.status, to)) {
        throw new AppError(
          ErrorCode.ORDER_STATE_INVALID,
          `A ${current.status.replace(/_/g, ' ')} order can't be marked ${to.replace(/_/g, ' ')}.`,
          HttpStatus.CONFLICT,
          { status: current.status, allowed: ORDER_TRANSITIONS[current.status] },
        );
      }
      // Conditional: a parallel tap on another device can't move it twice.
      const { count } = await tx.order.updateMany({
        where: { id: orderId, shopId, status: current.status },
        data: {
          status: to,
          ...((to === 'rejected' || to === 'cancelled') && { statusReason: reason }),
        },
      });
      if (count === 0) {
        throw new AppError(
          ErrorCode.ORDER_STATE_INVALID,
          'The order changed meanwhile. Reload it.',
          HttpStatus.CONFLICT,
          { status: current.status, allowed: [] },
        );
      }
      await tx.orderStatusEvent.create({ data: { orderId, status: to, actorId, reason } });
      await logActivity(tx, {
        actorId,
        action: 'order.status',
        targetType: 'order',
        targetId: orderId,
        before: { status: current.status },
        after: { status: to, ...(reason && { reason }) },
      });
      return tx.order.findUniqueOrThrow({ where: { id: orderId }, include: orderDetailInclude });
    });

    const body = CUSTOMER_MESSAGE[to](order.shop.name);
    await this.notifier.notify([
      {
        userId: order.userId,
        type: 'order_update',
        shopId,
        orderId,
        title: `Order #${order.number} ${TITLE[to]}`,
        body:
          to === 'rejected' || to === 'cancelled'
            ? `${body}: ${reason ?? ''}`.trim()
            : to === 'delivered'
              ? `${body} Pay ₹${formatRupees(order.total)} in cash if you haven't yet.`
              : body,
        link: `/orders/${orderId}`,
      },
    ]);
    return toShopOrder(order);
  }
}
