import {
  type CustomerOrder,
  type CustomerOrderSummary,
  isAdminRole,
  ORDER_TRANSITIONS,
  type OrderAddress,
  type OrderEvent,
  orderAddressSchema,
  type ShopOrder,
  type ShopOrderSummary,
  type Media as SharedMedia,
} from '@adsapp/shared';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';

/** What an order keeps of the address and the customer's contact, copied when placed. */
export const addressSnapshotSchema = orderAddressSchema.extend({
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
});
export type AddressSnapshot = z.infer<typeof addressSnapshotSchema>;

export const orderDetailInclude = {
  shop: {
    select: { id: true, slug: true, name: true, logo: true, whatsapp: true, landline: true },
  },
  items: { orderBy: { name: 'asc' } },
  events: { orderBy: { createdAt: 'asc' }, include: { actor: { select: { role: true } } } },
} satisfies Prisma.OrderInclude;

export type OrderDetailRow = Prisma.OrderGetPayload<{ include: typeof orderDetailInclude }>;

export const orderListInclude = {
  shop: { select: { id: true, slug: true, name: true, logo: true } },
  _count: { select: { items: true } },
} satisfies Prisma.OrderInclude;

export type OrderListRow = Prisma.OrderGetPayload<{ include: typeof orderListInclude }>;

type Media = (key: string | null) => SharedMedia | null;

export function parseSnapshot(value: unknown): AddressSnapshot | null {
  const parsed = addressSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function address(s: AddressSnapshot | null): OrderAddress | null {
  if (!s) return null;
  return {
    label: s.label,
    line: s.line,
    landmark: s.landmark,
    area: s.area,
    pincode: s.pincode,
    lat: s.lat,
    lng: s.lng,
  };
}

function base(
  o: Pick<
    OrderDetailRow,
    'id' | 'number' | 'status' | 'statusReason' | 'subtotal' | 'deliveryFee' | 'total' | 'createdAt'
  >,
) {
  return {
    id: o.id,
    number: Number(o.number),
    status: o.status,
    statusReason: o.statusReason,
    subtotal: o.subtotal,
    deliveryFee: o.deliveryFee,
    total: o.total,
    paymentMethod: 'cash_on_delivery' as const,
    createdAt: o.createdAt.toISOString(),
  };
}

export function timeline(o: OrderDetailRow): OrderEvent[] {
  return o.events.map((e) => ({
    status: e.status,
    at: e.createdAt.toISOString(),
    reason: e.reason,
    by: !e.actorId
      ? null
      : e.actorId === o.userId
        ? 'customer'
        : e.actor && isAdminRole(e.actor.role)
          ? 'adsapp'
          : 'shop',
  }));
}

export function lines(o: OrderDetailRow) {
  return o.items.map((i) => ({
    itemId: i.itemId,
    variantId: i.variantId,
    name: i.name,
    variantLabel: i.variantLabel,
    price: i.priceAtOrder,
    quantity: i.quantity,
    lineTotal: i.lineTotal,
  }));
}

export function toCustomerSummary(o: OrderListRow, media: Media): CustomerOrderSummary {
  return {
    ...base(o),
    shop: { id: o.shop.id, slug: o.shop.slug, name: o.shop.name, logo: media(o.shop.logo) },
    itemCount: o._count.items,
  };
}

export function toCustomerOrder(o: OrderDetailRow, media: Media): CustomerOrder {
  return {
    ...base(o),
    shop: {
      id: o.shop.id,
      slug: o.shop.slug,
      name: o.shop.name,
      logo: media(o.shop.logo),
      whatsapp: o.shop.whatsapp,
      landline: o.shop.landline,
    },
    items: lines(o),
    note: o.note,
    address: address(parseSnapshot(o.addressSnapshot)),
    timeline: timeline(o),
    canCancel: o.status === 'placed',
  };
}

export function toShopSummary(o: OrderListRow): ShopOrderSummary {
  const snap = parseSnapshot(o.addressSnapshot);
  return {
    ...base(o),
    customer: { name: snap?.customerName ?? null, phone: snap?.customerPhone ?? null },
    area: snap?.area ?? null,
    itemCount: o._count.items,
    nextStatuses: [...ORDER_TRANSITIONS[o.status]],
  };
}

export function toShopOrder(o: OrderDetailRow): ShopOrder {
  const snap = parseSnapshot(o.addressSnapshot);
  return {
    ...base(o),
    customer: { name: snap?.customerName ?? null, phone: snap?.customerPhone ?? null },
    area: snap?.area ?? null,
    itemCount: o.items.length,
    nextStatuses: [...ORDER_TRANSITIONS[o.status]],
    items: lines(o),
    note: o.note,
    address: address(snap),
    timeline: timeline(o),
  };
}
