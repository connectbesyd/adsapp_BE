import { DEFAULT_SHOP_TIMINGS, ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import { argOf } from '../../testing/mock-args';
import type { EventsService } from '../analytics/events.service';
import type { NotifierService } from '../notifications/notifier.service';
import { OrdersService } from './orders.service';
import type { WhatsappAlertsService } from '../whatsapp/whatsapp-alerts.service';

const DAY = 86_400_000;
const ITEM_A = '0196f2a0-0000-7000-8000-00000000000a';
const ITEM_B = '0196f2a0-0000-7000-8000-00000000000b';
const ALL_DAY = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [
    d,
    [{ open: '00:00', close: '24:00' }],
  ]),
);

describe('OrdersService (U-16, U-17, rule 6)', () => {
  let shop: Record<string, unknown> | null;
  let address: Record<string, unknown>[];
  let items: Record<string, unknown>[];
  let customer: { name: string | null; phone: string | null };
  let created: Record<string, unknown>;
  const db = {
    shop: { findUnique: jest.fn(() => Promise.resolve(shop)), findUniqueOrThrow: jest.fn() },
    user: { findUniqueOrThrow: jest.fn(() => Promise.resolve(customer)) },
    item: { findMany: jest.fn(() => Promise.resolve(items)) },
    order: {
      create: jest.fn(() => Promise.resolve(created)),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
    orderStatusEvent: { create: jest.fn() },
    $queryRaw: jest.fn(() => Promise.resolve(address)),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const notifier = { notify: jest.fn() };
  const events = { record: jest.fn() };
  const whatsapp = { orderPlaced: jest.fn() };
  const service = new OrdersService(
    prisma as unknown as PrismaService,
    { consume: jest.fn() } as unknown as RateLimitService,
    { publicUrl: (k: string) => k } as unknown as StorageService,
    notifier as unknown as NotifierService,
    events as unknown as EventsService,
    whatsapp as unknown as WhatsappAlertsService,
  );
  const place = (extra: Record<string, unknown> = {}) =>
    service.place('u1', {
      shopId: 's1',
      addressId: 'a1',
      items: [
        { itemId: ITEM_A, quantity: 2 },
        { itemId: ITEM_B, quantity: 1 },
      ],
      ...extra,
    });
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    shop = {
      id: 's1',
      name: 'Rani Boutique',
      status: 'live',
      ownerId: 'owner1',
      planCode: 'basic',
      timings: { ...ALL_DAY, holidays: [] },
      deliveryAddonUntil: new Date(Date.now() + 10 * DAY),
      deliveryEnabled: true,
      deliveryRadiusM: 5000,
      deliveryFee: 3000,
      minOrderValue: 20000,
      freeDeliveryAbove: 50000,
      deliveryHours: null,
      staff: [{ userId: 'staff1', disabledAt: null }],
    };
    address = [
      {
        id: 'a1',
        label: 'Home',
        line: '12 MG Road',
        landmark: null,
        area: 'Kakkanad',
        pincode: '682030',
        lat: 10,
        lng: 76,
        distance_m: 1200,
      },
    ];
    items = [
      {
        id: ITEM_A,
        name: 'Kurti',
        price: 15000,
        offerPrice: 12000,
        inStock: true,
        isHidden: false,
      },
      {
        id: ITEM_B,
        name: 'Dupatta',
        price: 8000,
        offerPrice: null,
        inStock: true,
        isHidden: false,
      },
    ];
    customer = { name: 'Asha', phone: '+919000000002' };
    created = {
      id: 'o1',
      number: 10234n,
      status: 'placed',
      statusReason: null,
      subtotal: 32000,
      deliveryFee: 3000,
      total: 35000,
      createdAt: new Date(),
      userId: 'u1',
      note: null,
      addressSnapshot: null,
      shop: { id: 's1', slug: 'rani', name: 'Rani', logo: null, whatsapp: null, landline: null },
      items: [],
      events: [],
    };
  });

  it('prices at the offer price, adds the delivery fee, copies names and prices, and alerts the shop', async () => {
    await place();
    const data = argOf<{ data: Record<string, unknown> }>(db.order.create).data;
    expect(data).toMatchObject({
      subtotal: 32000,
      deliveryFee: 3000,
      total: 35000,
      paymentMethod: 'on_delivery',
    });
    expect(data.items).toEqual({
      create: [
        expect.objectContaining({
          name: 'Kurti',
          priceAtOrder: 12000,
          quantity: 2,
          lineTotal: 24000,
        }),
        expect.objectContaining({
          name: 'Dupatta',
          priceAtOrder: 8000,
          quantity: 1,
          lineTotal: 8000,
        }),
      ],
    });
    expect(data.addressSnapshot).toMatchObject({
      area: 'Kakkanad',
      customerPhone: '+919000000002',
    });
    // Owner and active staff get the new-order alert.
    expect(argOf<{ userId: string }[]>(notifier.notify).map((n) => n.userId)).toEqual([
      'owner1',
      'staff1',
    ]);
    // And the WhatsApp order alert is queued after the order is saved (S-25).
    expect(whatsapp.orderPlaced).toHaveBeenCalledWith('o1', expect.any(Date));
    expect(events.record).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'order', refId: 'o1' }),
    );
  });

  it('delivery is free at or above the free-delivery amount', async () => {
    items[1] = { ...items[1], price: 26000 };
    await place();
    expect(argOf<{ data: Record<string, unknown> }>(db.order.create).data).toMatchObject({
      subtotal: 50000,
      deliveryFee: 0,
      total: 50000,
    });
  });

  it('only shops that take orders: live, add-on active, delivery on', async () => {
    shop = { ...shop, status: 'paused' };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.ORDERS_UNAVAILABLE);
    shop = { ...shop, status: 'live', deliveryAddonUntil: new Date(Date.now() - DAY) };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.ORDERS_UNAVAILABLE);
    shop = { ...shop, deliveryAddonUntil: new Date(Date.now() + DAY), deliveryEnabled: false };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.ORDERS_UNAVAILABLE);
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it('owners and staff cannot order from their own shop', async () => {
    shop = { ...shop, ownerId: 'u1' };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.OWN_SHOP_ORDER);
  });

  it('only inside delivery hours (and opening hours)', async () => {
    shop = {
      ...shop,
      timings: {
        ...DEFAULT_SHOP_TIMINGS,
        holidays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'],
      },
    };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.NOT_DELIVERING_NOW);
  });

  it('the address must be complete and inside the delivery distance', async () => {
    address = [{ ...address[0], distance_m: 7000 }];
    await expect(errorCode(place())).resolves.toBe(ErrorCode.OUTSIDE_DELIVERY_AREA);
    address = [{ ...address[0], distance_m: 100, line: null }];
    await expect(errorCode(place())).resolves.toBe(ErrorCode.ADDRESS_INCOMPLETE);
    address = [];
    await expect(errorCode(place())).resolves.toBe(ErrorCode.NOT_FOUND);
  });

  it('needs a phone so the shop can call: the account one, or contactPhone', async () => {
    customer = { name: 'Asha', phone: null };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.PHONE_REQUIRED);
    await place({ contactPhone: '+919000000003' });
    expect(
      argOf<{ data: { addressSnapshot: unknown } }>(db.order.create).data.addressSnapshot,
    ).toMatchObject({
      customerPhone: '+919000000003',
    });
  });

  it('refuses hidden or out-of-stock items, a small order and a changed total', async () => {
    items[0] = { ...items[0], inStock: false };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.ITEM_UNAVAILABLE);
    items[0] = { ...items[0], inStock: true };
    shop = { ...shop, minOrderValue: 40000 };
    await expect(errorCode(place())).resolves.toBe(ErrorCode.BELOW_MIN_ORDER);
    shop = { ...shop, minOrderValue: null };
    await expect(errorCode(place({ expectedTotal: 30000 }))).resolves.toBe(ErrorCode.PRICE_CHANGED);
  });

  it('refuses a total above ORDER_LIMITS.MAX_TOTAL instead of overflowing the column (LIM-18)', async () => {
    items[0] = { ...items[0], price: 100_000_000, offerPrice: null }; // ₹10 lakh each
    await expect(errorCode(place())).resolves.toBe(ErrorCode.ORDER_TOO_LARGE);
    expect(db.order.create).not.toHaveBeenCalled();
  });

  it('the customer can cancel only before the shop accepts', async () => {
    db.order.updateMany.mockResolvedValueOnce({ count: 0 });
    db.order.findFirst.mockResolvedValueOnce({ status: 'accepted' });
    await expect(errorCode(service.cancel('u1', 'o1', {}))).resolves.toBe(
      ErrorCode.ORDER_STATE_INVALID,
    );
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', userId: 'u1', status: 'placed' },
      data: { status: 'cancelled', statusReason: 'Cancelled by the customer' },
    });
  });
});
