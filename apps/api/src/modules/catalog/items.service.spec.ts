import { ErrorCode, ordersAccess } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { ShopMediaService } from '../shops/shop-media.service';
import { ItemsService } from './items.service';
import { PlanLimitService } from './plan-limit.service';

const day = 86_400_000;
const addonValid = () => new Date(Date.now() + 30 * day);

describe('Store items only for shops that take delivery orders (S-06)', () => {
  let shop: { planCode: string; deliveryAddonUntil: Date | null; deliveryEnabled: boolean };
  let deliveryAddonAllowed: boolean;
  const db = {
    shop: { findUniqueOrThrow: jest.fn(() => Promise.resolve(shop)) },
    plan: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          deliveryAddonAllowed,
          maxOfferItems: 20,
          maxCoupons: 3,
          maxBanners: 0,
          maxStaff: 1,
        }),
      ),
    },
    item: {
      create: jest.fn().mockResolvedValue({
        id: 'i1',
        name: 'Bangles',
        description: null,
        category: null,
        photo: null,
        price: 100,
        offerPrice: null,
        inStock: true,
        isHidden: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue({ id: 'i1', offerPrice: null, isHidden: false }),
      update: jest.fn(),
      createMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const media = {
    url: (k: string) => k,
    assertKey: jest.fn(),
    createUpload: jest.fn().mockResolvedValue({}),
  };
  const service = new ItemsService(
    prisma as unknown as PrismaService,
    new PlanLimitService(),
    media as unknown as ShopMediaService,
  );
  const error = (p: Promise<unknown>) =>
    p.then(() => 'ok').catch((e: AppError) => ({ code: e.code, details: e.details }));
  const item = { name: 'Bangles', price: 100, inStock: true, isHidden: false };

  beforeEach(() => {
    jest.clearAllMocks();
    shop = { planCode: 'basic', deliveryAddonUntil: addonValid(), deliveryEnabled: true };
    deliveryAddonAllowed = true;
  });

  it('lets a shop with an active Delivery add-on and delivery on add items', async () => {
    await expect(error(service.create('s1', item))).resolves.toBe('ok');
  });

  it('refuses a Free shop: upgrade', async () => {
    shop = { planCode: 'free', deliveryAddonUntil: null, deliveryEnabled: false };
    deliveryAddonAllowed = false;
    await expect(error(service.create('s1', item))).resolves.toEqual({
      code: ErrorCode.ITEMS_NEED_ORDERS,
      details: { reason: 'plan' },
    });
    expect(db.item.create).not.toHaveBeenCalled();
  });

  it('refuses a paid shop without the add-on, or with an expired one: buy the add-on', async () => {
    for (const until of [null, new Date(Date.now() - day)]) {
      shop = { planCode: 'premium', deliveryAddonUntil: until, deliveryEnabled: true };
      await expect(error(service.create('s1', item))).resolves.toEqual({
        code: ErrorCode.ITEMS_NEED_ORDERS,
        details: { reason: 'addon' },
      });
    }
  });

  it('refuses every item change while delivery is switched off: switch it on', async () => {
    shop = { planCode: 'basic', deliveryAddonUntil: addonValid(), deliveryEnabled: false };
    for (const run of [
      () => service.create('s1', item),
      () => service.replace('s1', 'i1', item),
      () => service.import('s1', { items: [item] }),
      () => service.createUpload('s1', { kind: 'item', contentType: 'image/jpeg', size: 10 }),
    ]) {
      await expect(error(run())).resolves.toEqual({
        code: ErrorCode.ITEMS_NEED_ORDERS,
        details: { reason: 'delivery_off' },
      });
    }
    expect(db.item.update).not.toHaveBeenCalled();
    expect(db.item.createMany).not.toHaveBeenCalled();
  });

  it('keeps old items listed for the owner (read-only), and posters still upload', async () => {
    shop = { planCode: 'basic', deliveryAddonUntil: null, deliveryEnabled: true };
    await expect(service.list('s1')).resolves.toEqual({ items: [], itemsEnabled: false });
    await expect(
      error(service.createUpload('s1', { kind: 'poster', contentType: 'image/jpeg', size: 10 })),
    ).resolves.toBe('ok');
  });

  it('ordersAccess explains what is missing, in order', () => {
    const on = { deliveryAddonUntil: addonValid(), deliveryEnabled: true };
    expect(ordersAccess({ deliveryAddonAllowed: true }, on)).toEqual({
      takesOrders: true,
      reason: null,
    });
    expect(ordersAccess({ deliveryAddonAllowed: false }, on).reason).toBe('plan');
    expect(
      ordersAccess({ deliveryAddonAllowed: true }, { ...on, deliveryAddonUntil: null }).reason,
    ).toBe('addon');
    expect(
      ordersAccess({ deliveryAddonAllowed: true }, { ...on, deliveryEnabled: false }).reason,
    ).toBe('delivery_off');
  });
});
