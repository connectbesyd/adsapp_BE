import {
  canMoveOrder,
  ErrorCode,
  ORDER_TRANSITIONS,
  updateOrderStatusSchema,
} from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { NotifierService } from '../notifications/notifier.service';
import { ShopOrdersService } from './shop-orders.service';

describe('ShopOrdersService (S-11, S-12, rule 6)', () => {
  let current: { status: string } | null;
  let moved: number;
  const order = {
    id: 'o1',
    number: 10234n,
    status: 'accepted',
    statusReason: null,
    subtotal: 32000,
    deliveryFee: 3000,
    total: 35000,
    createdAt: new Date(),
    userId: 'u1',
    shopId: 's1',
    note: null,
    addressSnapshot: {
      label: 'Home',
      line: 'x',
      landmark: null,
      area: 'Kakkanad',
      pincode: null,
      lat: 1,
      lng: 1,
      customerName: 'Asha',
      customerPhone: '+919000000002',
    },
    shop: { id: 's1', slug: 'rani', name: 'Rani', logo: null, whatsapp: null, landline: null },
    items: [],
    events: [],
  };
  const db = {
    order: {
      findFirst: jest.fn(() => Promise.resolve(current)),
      updateMany: jest.fn(() => Promise.resolve({ count: moved })),
      findUniqueOrThrow: jest.fn().mockResolvedValue(order),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    orderStatusEvent: { create: jest.fn() },
    activityLog: { create: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const notifier = { notify: jest.fn() };
  const service = new ShopOrdersService(
    prisma as unknown as PrismaService,
    notifier as unknown as NotifierService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    current = { status: 'placed' };
    moved = 1;
  });

  it('only forward along the allowed path; reject and cancel only before preparing', () => {
    expect(canMoveOrder('placed', 'accepted')).toBe(true);
    expect(canMoveOrder('accepted', 'out_for_delivery')).toBe(true); // preparing is optional
    expect(canMoveOrder('out_for_delivery', 'delivered')).toBe(true);
    expect(canMoveOrder('placed', 'delivered')).toBe(false);
    expect(canMoveOrder('preparing', 'accepted')).toBe(false);
    expect(canMoveOrder('preparing', 'cancelled')).toBe(false);
    for (const end of ['delivered', 'rejected', 'cancelled'] as const) {
      expect(ORDER_TRANSITIONS[end]).toEqual([]);
    }
  });

  it('reject and cancel need a reason for the customer', () => {
    expect(updateOrderStatusSchema.safeParse({ status: 'rejected' }).success).toBe(false);
    expect(
      updateOrderStatusSchema.safeParse({ status: 'rejected', reason: 'Out of stock' }).success,
    ).toBe(true);
    expect(updateOrderStatusSchema.safeParse({ status: 'accepted' }).success).toBe(true);
  });

  it('a move is one conditional update, writes the timeline and the activity log, and tells the customer', async () => {
    await service.move('s1', 'staff1', 'o1', { status: 'accepted' });
    expect(db.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o1', shopId: 's1', status: 'placed' },
      data: { status: 'accepted' },
    });
    expect(db.orderStatusEvent.create).toHaveBeenCalledWith({
      data: { orderId: 'o1', status: 'accepted', actorId: 'staff1', reason: null },
    });
    expect(db.activityLog.create).toHaveBeenCalled();
    expect(notifier.notify).toHaveBeenCalledWith([
      expect.objectContaining({ userId: 'u1', type: 'order_update', orderId: 'o1' }),
    ]);
  });

  it('refuses a jump or a step back, and a parallel change', async () => {
    await expect(errorCode(service.move('s1', 'x', 'o1', { status: 'delivered' }))).resolves.toBe(
      ErrorCode.ORDER_STATE_INVALID,
    );
    moved = 0;
    await expect(errorCode(service.move('s1', 'x', 'o1', { status: 'accepted' }))).resolves.toBe(
      ErrorCode.ORDER_STATE_INVALID,
    );
    expect(db.orderStatusEvent.create).not.toHaveBeenCalled();
  });

  it("another shop's order is not found", async () => {
    current = null;
    await expect(errorCode(service.move('s2', 'x', 'o1', { status: 'accepted' }))).resolves.toBe(
      ErrorCode.NOT_FOUND,
    );
  });

  it('pages the "In progress" tab on the server: accepted, preparing and out for delivery', async () => {
    await service.list('s1', { status: 'in_progress', limit: 30 });
    expect(db.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { shopId: 's1', status: { in: ['accepted', 'preparing', 'out_for_delivery'] } },
      }),
    );
  });
});
