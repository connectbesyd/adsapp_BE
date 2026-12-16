import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ACTIVE_ORDER_STATUSES,
  type cancelOrderSchema,
  type CustomerOrder,
  type CustomerOrderPage,
  type customerOrderQuerySchema,
  deliveryHoursSchema,
  ErrorCode,
  formatRupees,
  isDeliveringAt,
  ORDER_LIMITS,
  ordersAccess,
  type placeOrderSchema,
  shopTimingsSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { EventsService } from '../analytics/events.service';
import { hasVerifiedPhone, phoneNotVerified } from '../auth/verified-phone';
import { NotifierService } from '../notifications/notifier.service';
import { WhatsappAlertsService } from '../whatsapp/whatsapp-alerts.service';
import { assertOrderRoom } from './order-quota';
import {
  type AddressSnapshot,
  orderDetailInclude,
  orderListInclude,
  toCustomerOrder,
  toCustomerSummary,
} from './order.mapper';

type PlaceOrder = z.output<typeof placeOrderSchema>;
type ListQuery = z.output<typeof customerOrderQuerySchema>;
type CancelOrder = z.output<typeof cancelOrderSchema>;

interface AddressRow {
  id: string;
  label: string;
  line: string | null;
  landmark: string | null;
  area: string | null;
  pincode: string | null;
  lat: number;
  lng: number;
  distance_m: number | null;
}

const fail = (
  code: ErrorCode,
  message: string,
  status: HttpStatus,
  details?: Record<string, unknown>,
) => new AppError(code, message, status, details);

const notFound = () => fail(ErrorCode.NOT_FOUND, 'Order not found.', HttpStatus.NOT_FOUND);

/**
 * Ordering from the customer's side (U-16, U-17). The cart lives on the
 * device; placing an order re-checks everything on the server (rule 6):
 * the shop is live and takes orders (Delivery add-on on), it is inside its
 * delivery hours, the saved location is complete and inside the delivery
 * distance, every item is visible and in stock, and the subtotal reaches the
 * minimum order. Prices are the shop's current prices (offer price first),
 * copied into the order. Cash on delivery. The customer can cancel until the
 * shop accepts. Ordering needs a phone verified by a WhatsApp code
 * (PHONE_NOT_VERIFIED, checked first); the shop calls that number.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly storage: StorageService,
    private readonly notifier: NotifierService,
    private readonly events: EventsService,
    private readonly whatsapp: WhatsappAlertsService,
  ) {}

  async place(userId: string, input: PlaceOrder): Promise<CustomerOrder> {
    // First, so the day's order allowance isn't used up by a refused tap.
    const customer = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { name: true, phone: true, phoneVerifiedAt: true },
    });
    if (!hasVerifiedPhone(customer)) throw phoneNotVerified();
    const phone = customer.phone!;
    await this.rateLimit.consume(
      `orders:${userId}`,
      ORDER_LIMITS.DAILY_PER_USER,
      86_400,
      `You can place up to ${ORDER_LIMITS.DAILY_PER_USER} orders a day.`,
    );
    const now = new Date();
    const shop = await this.prisma.shop.findUnique({
      where: { id: input.shopId },
      select: {
        id: true,
        name: true,
        status: true,
        ownerId: true,
        planCode: true,
        timings: true,
        deliveryAddonUntil: true,
        deliveryEnabled: true,
        deliveryRadiusM: true,
        deliveryFee: true,
        minOrderValue: true,
        freeDeliveryAbove: true,
        deliveryHours: true,
        staff: { select: { userId: true, disabledAt: true } },
        package: { select: { includesDelivery: true, maxOrdersMonthly: true } },
      },
    });
    if (!shop || shop.status !== 'live') throw ordersUnavailable('shop_not_live');
    if (shop.ownerId === userId || shop.staff.some((s) => s.userId === userId)) {
      throw fail(
        ErrorCode.OWN_SHOP_ORDER,
        "You can't order from your own shop.",
        HttpStatus.FORBIDDEN,
      );
    }
    const access = ordersAccess(shop, now);
    if (!access.takesOrders || shop.deliveryRadiusM == null) {
      throw ordersUnavailable(access.reason ?? 'delivery_off');
    }
    const timings = shopTimingsSchema.safeParse(shop.timings);
    const hours = deliveryHoursSchema.safeParse(shop.deliveryHours);
    if (
      !isDeliveringAt(timings.success ? timings.data : null, hours.success ? hours.data : null, now)
    ) {
      throw fail(
        ErrorCode.NOT_DELIVERING_NOW,
        `${shop.name} isn't taking delivery orders right now.`,
        HttpStatus.CONFLICT,
        { hours: hours.success ? hours.data : null },
      );
    }

    const address = await this.address(userId, input.addressId, shop.id);
    const missing = [!address.line && 'line', !address.area && 'area'].filter(Boolean);
    if (missing.length > 0) {
      throw fail(
        ErrorCode.ADDRESS_INCOMPLETE,
        'Add the house or street and the area to this saved location first.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { missing },
      );
    }
    if (address.distance_m == null || address.distance_m > shop.deliveryRadiusM) {
      throw fail(
        ErrorCode.OUTSIDE_DELIVERY_AREA,
        `${shop.name} doesn't deliver to this address.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { distanceM: Math.round(address.distance_m ?? 0), radiusM: shop.deliveryRadiusM },
      );
    }

    const lines = await this.price(shop.id, input.items);
    const subtotal = lines.reduce((sum, l) => sum + l.lineTotal, 0);
    if (shop.minOrderValue != null && subtotal < shop.minOrderValue) {
      throw fail(
        ErrorCode.BELOW_MIN_ORDER,
        `The minimum order is ₹${formatRupees(shop.minOrderValue)}.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { minOrderValue: shop.minOrderValue, subtotal },
      );
    }
    const deliveryFee =
      shop.freeDeliveryAbove != null && subtotal >= shop.freeDeliveryAbove
        ? 0
        : (shop.deliveryFee ?? 0);
    const total = subtotal + deliveryFee;
    if (total > ORDER_LIMITS.MAX_TOTAL) {
      throw fail(
        ErrorCode.ORDER_TOO_LARGE,
        `An order can be at most ₹${formatRupees(ORDER_LIMITS.MAX_TOTAL)}. Split it into smaller orders.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { maxTotal: ORDER_LIMITS.MAX_TOTAL, total },
      );
    }
    if (input.expectedTotal != null && input.expectedTotal !== total) {
      throw fail(
        ErrorCode.PRICE_CHANGED,
        'Prices changed since you opened the cart. Check the new total.',
        HttpStatus.CONFLICT,
        { subtotal, deliveryFee, total },
      );
    }

    const snapshot: AddressSnapshot = {
      label: address.label,
      line: address.line,
      landmark: address.landmark,
      area: address.area,
      pincode: address.pincode,
      lat: address.lat,
      lng: address.lng,
      customerName: customer.name,
      customerPhone: phone,
    };
    const order = await this.prisma.$transaction(async (tx) => {
      await assertOrderRoom(tx, shop, now);
      const created = await tx.order.create({
        data: {
          shopId: shop.id,
          userId,
          addressId: address.id,
          addressSnapshot: snapshot,
          subtotal,
          deliveryFee,
          total,
          paymentMethod: 'on_delivery',
          note: input.note ?? null,
          items: { create: lines },
          events: { create: { status: 'placed', actorId: userId } },
        },
        include: orderDetailInclude,
      });
      return created;
    });

    const staff = shop.staff.filter((s) => !s.disabledAt).map((s) => s.userId);
    await this.notifier.notify(
      [shop.ownerId, ...staff].map((recipient) => ({
        userId: recipient,
        type: 'new_order' as const,
        shopId: shop.id,
        orderId: order.id,
        title: `New order #${order.number}`,
        body: `₹${formatRupees(total)} · ${lines.length} item${lines.length === 1 ? '' : 's'} · ${address.area}`,
        link: `/shop/orders/${order.id}`,
      })),
    );
    // WhatsApp order alert to the shop (S-25): paid with credits, never holds up the order.
    await this.whatsapp.orderPlaced(order.id, now);
    await this.events.record({ shopId: shop.id, type: 'order', actorKey: userId, refId: order.id });
    return toCustomerOrder(order, (k) => this.media(k));
  }

  async list(userId: string, q: ListQuery): Promise<CustomerOrderPage> {
    const rows = await this.prisma.order.findMany({
      where: {
        userId,
        ...(q.status === 'active' && { status: { in: [...ACTIVE_ORDER_STATUSES] } }),
        ...(q.status === 'past' && { status: { notIn: [...ACTIVE_ORDER_STATUSES] } }),
        ...(q.cursor && { id: { lt: q.cursor } }),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: orderListInclude,
    });
    const page = rows.slice(0, q.limit);
    return {
      orders: page.map((o) => toCustomerSummary(o, (k) => this.media(k))),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async get(userId: string, orderId: string): Promise<CustomerOrder> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: orderDetailInclude,
    });
    if (!order) throw notFound();
    return toCustomerOrder(order, (k) => this.media(k));
  }

  /** Only before the shop accepts; after that the customer calls the shop. */
  async cancel(userId: string, orderId: string, input: CancelOrder): Promise<CustomerOrder> {
    const reason = input.reason || 'Cancelled by the customer';
    const order = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, userId, status: 'placed' },
        data: { status: 'cancelled', statusReason: reason },
      });
      if (count === 0) {
        const current = await tx.order.findFirst({
          where: { id: orderId, userId },
          select: { status: true },
        });
        if (!current) throw notFound();
        throw fail(
          ErrorCode.ORDER_STATE_INVALID,
          'The shop already accepted this order. Call the shop to cancel it.',
          HttpStatus.CONFLICT,
          { status: current.status, allowed: [] },
        );
      }
      await tx.orderStatusEvent.create({
        data: { orderId, status: 'cancelled', actorId: userId, reason },
      });
      return tx.order.findUniqueOrThrow({ where: { id: orderId }, include: orderDetailInclude });
    });
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: order.shopId },
      select: { ownerId: true, staff: { where: { disabledAt: null }, select: { userId: true } } },
    });
    await this.notifier.notify(
      [shop.ownerId, ...shop.staff.map((s) => s.userId)].map((recipient) => ({
        userId: recipient,
        type: 'order_update' as const,
        shopId: order.shopId,
        orderId,
        title: `Order #${order.number} cancelled`,
        body: `The customer cancelled: ${reason}`,
        link: `/shop/orders/${orderId}`,
      })),
    );
    return toCustomerOrder(order, (k) => this.media(k));
  }

  /** The user's own saved location, with its distance to the shop. */
  private async address(userId: string, addressId: string, shopId: string): Promise<AddressRow> {
    const [row] = await this.prisma.$queryRaw<AddressRow[]>`
      SELECT a.id, a.label, a.line, a.landmark, a.area, a.pincode,
             ST_Y(a.location::geometry) AS lat, ST_X(a.location::geometry) AS lng,
             ST_Distance(a.location, s.location) AS distance_m
      FROM addresses a, shops s
      WHERE a.id = ${addressId}::uuid AND a.user_id = ${userId}::uuid AND s.id = ${shopId}::uuid`;
    if (!row) {
      throw fail(ErrorCode.NOT_FOUND, 'Saved location not found.', HttpStatus.NOT_FOUND, {
        field: 'addressId',
      });
    }
    return row;
  }

  /**
   * Current prices (offer price when set) of visible, in-stock items of this
   * shop. An item with sizes is priced by the size picked, which must be one of
   * its sizes and in stock; an item without sizes takes no size.
   */
  private async price(
    shopId: string,
    wanted: PlaceOrder['items'],
  ): Promise<Prisma.OrderItemCreateWithoutOrderInput[]> {
    const items = await this.prisma.item.findMany({
      where: { shopId, id: { in: [...new Set(wanted.map((w) => w.itemId))] } },
      select: {
        id: true,
        name: true,
        price: true,
        offerPrice: true,
        inStock: true,
        isHidden: true,
        variants: {
          select: { id: true, label: true, price: true, offerPrice: true, inStock: true },
        },
      },
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    const priced = wanted.map((w) => {
      const item = byId.get(w.itemId);
      if (!item || item.isHidden || !item.inStock) return { w, line: null };
      if (item.variants.length === 0) {
        if (w.variantId) return { w, line: null };
        return { w, line: { item, variant: null, unit: item.offerPrice ?? item.price } };
      }
      const variant = item.variants.find((v) => v.id === w.variantId);
      if (!variant || !variant.inStock) return { w, line: null };
      return { w, line: { item, variant, unit: variant.offerPrice ?? variant.price } };
    });
    const unavailable = priced.filter((p) => p.line === null).map((p) => p.w);
    if (unavailable.length > 0) {
      throw fail(
        ErrorCode.ITEM_UNAVAILABLE,
        'Some items are no longer available. Remove them from the cart.',
        HttpStatus.CONFLICT,
        {
          itemIds: [...new Set(unavailable.map((w) => w.itemId))],
          lines: unavailable.map((w) => ({ itemId: w.itemId, variantId: w.variantId ?? null })),
        },
      );
    }
    return priced.map(({ w, line }) => {
      const { item, variant, unit } = line!;
      return {
        item: { connect: { id: item.id } },
        ...(variant && { variant: { connect: { id: variant.id } } }),
        name: item.name,
        variantLabel: variant?.label ?? null,
        priceAtOrder: unit,
        quantity: w.quantity,
        lineTotal: unit * w.quantity,
      };
    });
  }

  private media(key: string | null) {
    return key ? this.storage.media(key) : null;
  }
}

function ordersUnavailable(reason: string): AppError {
  const message =
    {
      shop_not_live: 'This shop is not on Adsapp right now.',
      plan: "This shop doesn't take delivery orders.",
      addon: "This shop doesn't take delivery orders.",
      delivery_off: "This shop isn't taking delivery orders right now.",
    }[reason] ?? "This shop doesn't take delivery orders.";
  return fail(ErrorCode.ORDERS_UNAVAILABLE, message, HttpStatus.CONFLICT, { reason });
}
