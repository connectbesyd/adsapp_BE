import { z } from 'zod';
import { mediaSchema } from './shops.js';

/**
 * Orders (U-16, U-17, S-11, S-12). Home delivery only, from shops that take
 * orders (Delivery add-on active and delivery switched on), cash on delivery
 * in the MVP. One shop per order. Item names and prices are copied into the
 * order, so later edits never change it.
 */

export const OrderStatus = {
  PLACED: 'placed',
  ACCEPTED: 'accepted',
  PREPARING: 'preparing',
  OUT_FOR_DELIVERY: 'out_for_delivery',
  DELIVERED: 'delivered',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
} as const;
export type OrderStatus = (typeof OrderStatus)[keyof typeof OrderStatus];

/**
 * Allowed moves (rule 6): forward along placed → accepted → preparing →
 * out_for_delivery → delivered ("preparing" can be skipped), and
 * placed | accepted → rejected | cancelled. Nothing moves back.
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  placed: ['accepted', 'rejected', 'cancelled'],
  accepted: ['preparing', 'out_for_delivery', 'rejected', 'cancelled'],
  preparing: ['out_for_delivery'],
  out_for_delivery: ['delivered'],
  delivered: [],
  rejected: [],
  cancelled: [],
};

export function canMoveOrder(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Rejecting or cancelling needs a reason the customer sees (S-11). */
export function orderMoveNeedsReason(to: OrderStatus): boolean {
  return to === 'rejected' || to === 'cancelled';
}

/** Still in progress: shown on the shop's live board. */
export const ACTIVE_ORDER_STATUSES: readonly OrderStatus[] = [
  'placed',
  'accepted',
  'preparing',
  'out_for_delivery',
];

export const ORDER_LIMITS = {
  MAX_LINES: 50,
  MAX_QUANTITY: 20,
  NOTE_MAX: 300,
  /** Orders a user can place per day (PRD §15: fake cash-on-delivery orders). */
  DAILY_PER_USER: 10,
  /**
   * Largest order total in paise (₹5,00,000), delivery fee included. A cash
   * order above it is not plausible, and the `orders` money columns are
   * 32-bit (max ≈ ₹2.1 crore), which 50 lines × 20 × ₹10 lakh would overflow
   * (audit LIM-18).
   */
  MAX_TOTAL: 50_000_000,
} as const;

/** POST /orders. The cart is kept on the device; the server re-prices it. */
export const placeOrderSchema = z.object({
  shopId: z.uuid(),
  /** One of the user's saved locations (U-18); it must have an address line and area. */
  addressId: z.uuid(),
  items: z
    .array(
      z.object({
        itemId: z.uuid(),
        /** The size picked; required for items with sizes, absent for the rest. */
        variantId: z.uuid().nullish(),
        quantity: z.number().int().min(1).max(ORDER_LIMITS.MAX_QUANTITY),
      }),
    )
    .min(1)
    .max(ORDER_LIMITS.MAX_LINES)
    .refine(
      (lines) =>
        new Set(lines.map((l) => `${l.itemId}/${l.variantId ?? ''}`)).size === lines.length,
      { message: 'Each item (and size) once; use the quantity' },
    ),
  /** Note to the shop, e.g. "Ring the bell twice". */
  note: z.string().trim().max(ORDER_LIMITS.NOTE_MAX).nullish(),
  /** The total the cart showed; if the server's total differs the answer is PRICE_CHANGED. */
  expectedTotal: z.number().int().nonnegative().nullish(),
});
export type PlaceOrderInput = z.input<typeof placeOrderSchema>;

export const orderLineSchema = z.object({
  itemId: z.string().nullable(),
  /** The size ordered (null for items without sizes, or a size deleted since). */
  variantId: z.string().nullable(),
  name: z.string(),
  /** The size's label when ordered, e.g. "2 kg"; show it after the name. */
  variantLabel: z.string().nullable(),
  /** Price per unit when ordered (the offer price if there was one). */
  price: z.number().int(),
  quantity: z.number().int(),
  lineTotal: z.number().int(),
});
export type OrderLine = z.infer<typeof orderLineSchema>;

export const orderEventSchema = z.object({
  status: z.enum(OrderStatus),
  at: z.iso.datetime(),
  reason: z.string().nullable(),
  /** Who made the change. */
  by: z.enum(['customer', 'shop', 'adsapp']).nullable(),
});
export type OrderEvent = z.infer<typeof orderEventSchema>;

/** The delivery address as it was when ordering. Null after the customer deleted their account. */
export const orderAddressSchema = z.object({
  label: z.string(),
  line: z.string().nullable(),
  landmark: z.string().nullable(),
  area: z.string().nullable(),
  pincode: z.string().nullable(),
  lat: z.number(),
  lng: z.number(),
});
export type OrderAddress = z.infer<typeof orderAddressSchema>;

const money = {
  subtotal: z.number().int(),
  deliveryFee: z.number().int(),
  total: z.number().int(),
};

const orderBase = {
  id: z.string(),
  /** Short number shown to people, e.g. 10234 → "#10234". */
  number: z.number().int(),
  status: z.enum(OrderStatus),
  /** Reject or cancel reason. */
  statusReason: z.string().nullable(),
  ...money,
  paymentMethod: z.literal('cash_on_delivery'),
  createdAt: z.iso.datetime(),
};

const orderShop = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  logo: mediaSchema.nullable(),
});

/** In the customer's order list (U-17). */
export const customerOrderSummarySchema = z.object({
  ...orderBase,
  shop: orderShop,
  itemCount: z.number().int(),
});
export type CustomerOrderSummary = z.infer<typeof customerOrderSummarySchema>;

/** Order detail with the status timeline (U-17). */
export const customerOrderSchema = z.object({
  ...orderBase,
  shop: orderShop.extend({ whatsapp: z.string().nullable(), landline: z.string().nullable() }),
  items: z.array(orderLineSchema),
  note: z.string().nullable(),
  address: orderAddressSchema.nullable(),
  timeline: z.array(orderEventSchema),
  /** The customer can still cancel (only before the shop accepts). */
  canCancel: z.boolean(),
});
export type CustomerOrder = z.infer<typeof customerOrderSchema>;

export const customerOrderQuerySchema = z.object({
  /** active = not delivered, rejected or cancelled yet; past = finished. */
  status: z.enum(['all', 'active', 'past']).default('all'),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type CustomerOrderQuery = z.input<typeof customerOrderQuerySchema>;

export const customerOrderPageSchema = z.object({
  orders: z.array(customerOrderSummarySchema),
  nextCursor: z.string().nullable(),
});
export type CustomerOrderPage = z.infer<typeof customerOrderPageSchema>;

export const cancelOrderSchema = z.object({
  reason: z.string().trim().max(200).nullish(),
});
export type CancelOrderInput = z.input<typeof cancelOrderSchema>;

// ─── Shop side (S-11, S-12) ─────────────────────────────────────────

/** Only the shop that received the order sees the phone (rule 13). */
const orderCustomer = z.object({ name: z.string().nullable(), phone: z.string().nullable() });

export const shopOrderSummarySchema = z.object({
  ...orderBase,
  customer: orderCustomer,
  area: z.string().nullable(),
  itemCount: z.number().int(),
  /** Buttons to show: the statuses this order can move to. */
  nextStatuses: z.array(z.enum(OrderStatus)),
});
export type ShopOrderSummary = z.infer<typeof shopOrderSummarySchema>;

export const shopOrderSchema = shopOrderSummarySchema.extend({
  items: z.array(orderLineSchema),
  note: z.string().nullable(),
  address: orderAddressSchema.nullable(),
  timeline: z.array(orderEventSchema),
});
export type ShopOrder = z.infer<typeof shopOrderSchema>;

export const shopOrderQuerySchema = z
  .object({
    /**
     * active = placed, accepted, preparing or out for delivery; in_progress =
     * active without placed (accepted, preparing, out for delivery), the
     * board's "In progress" tab, paged by the server.
     */
    status: z.enum(['all', 'active', 'in_progress', ...Object.values(OrderStatus)]).default('all'),
    /** Inclusive dates, YYYY-MM-DD (India time). */
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    cursor: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '"from" must be before "to"',
    path: ['from'],
  });
export type ShopOrderQuery = z.input<typeof shopOrderQuerySchema>;

export const shopOrderPageSchema = z.object({
  orders: z.array(shopOrderSummarySchema),
  nextCursor: z.string().nullable(),
  /** For the board's badges: new (placed) and all in-progress orders. */
  counts: z.object({ placed: z.number().int(), active: z.number().int() }),
});
export type ShopOrderPage = z.infer<typeof shopOrderPageSchema>;

/** POST /shop/orders/:id/status. Reject and cancel need a reason. */
export const updateOrderStatusSchema = z
  .object({
    status: z.enum([
      'accepted',
      'preparing',
      'out_for_delivery',
      'delivered',
      'rejected',
      'cancelled',
    ]),
    reason: z.string().trim().min(3).max(200).nullish(),
  })
  .refine((u) => !orderMoveNeedsReason(u.status) || !!u.reason, {
    message: 'Tell the customer why',
    path: ['reason'],
  });
export type UpdateOrderStatusInput = z.input<typeof updateOrderStatusSchema>;
