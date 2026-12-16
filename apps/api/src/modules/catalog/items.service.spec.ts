import { ErrorCode, ITEM_LIMITS, ordersAccess, PACKAGE_DEFAULTS } from '@adsapp/shared';
import type { SettingsService } from '../../common/settings/settings.service';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { ShopMediaService } from '../shops/shop-media.service';
import { argOf } from '../../testing/mock-args';
import { ItemsService } from './items.service';
import { PlanLimitService } from './plan-limit.service';

const day = 86_400_000;
const addonValid = () => new Date(Date.now() + 30 * day);

describe('Store items only for shops that take delivery orders (S-06)', () => {
  let shop: { planCode: string; deliveryAddonUntil: Date | null; deliveryEnabled: boolean };
  /** The shop's package (`shopPackage` reads it through `shop.findUnique`). */
  let pkg = 'basic_delivery';
  const packageRow = () => {
    const p = PACKAGE_DEFAULTS.find((d) => d.code === pkg)!;
    return { ...p, plan: { code: p.planCode } };
  };
  const db = {
    shop: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve(shop)),
      findUnique: jest.fn(() => Promise.resolve({ package: packageRow() })),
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
        variants: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findMany: jest.fn().mockResolvedValue([]),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'i1',
        name: 'Bangles',
        description: null,
        category: null,
        photo: null,
        price: 100,
        offerPrice: null,
        inStock: true,
        isHidden: false,
        variants: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findFirst: jest.fn().mockResolvedValue({ id: 'i1', offerPrice: null, isHidden: false }),
      update: jest.fn(),
      createMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    itemVariant: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const media = {
    url: (k: string) => ({ key: k, url: k, sizes: { sm: k, md: k, lg: k } }),
    assertKeys: jest.fn(),
    createUpload: jest.fn().mockResolvedValue({}),
  };
  let maxItemsPerShop = 2000;
  const settings = { get: jest.fn(() => Promise.resolve({ maxItemsPerShop })) };
  const service = new ItemsService(
    prisma as unknown as PrismaService,
    new PlanLimitService(),
    media as unknown as ShopMediaService,
    settings as unknown as SettingsService,
  );
  const error = (p: Promise<unknown>) =>
    p.then(() => 'ok').catch((e: AppError) => ({ code: e.code, details: e.details }));
  const item = {
    name: 'Bangles',
    price: 100,
    inStock: true,
    isHidden: false,
    optionNames: [],
    variants: [],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    db.item.count.mockResolvedValue(0);
    maxItemsPerShop = 2000;
    pkg = 'basic_delivery';
    shop = { planCode: 'basic', deliveryAddonUntil: addonValid(), deliveryEnabled: true };
  });

  it('lets a shop with an active Delivery add-on and delivery on add items', async () => {
    await expect(error(service.create('s1', item))).resolves.toBe('ok');
  });

  it('counts every item against the limit, with or without an offer price', async () => {
    db.item.count.mockResolvedValue(10);
    const onOffer = { ...item, offerPrice: 80 };
    await expect(error(service.create('s1', onOffer))).resolves.toBe('ok');
    db.item.update.mockResolvedValueOnce(await db.item.create());
    await expect(error(service.replace('s1', 'i1', onOffer))).resolves.toBe('ok');
    const rows = Array.from({ length: 30 }, () => onOffer);
    db.item.createMany.mockResolvedValueOnce({ count: 30 });
    await expect(service.import('s1', { items: rows })).resolves.toEqual({ created: 30 });
    // The item limit counts all of the shop's items (LIM-15), not only offer items.
    for (const [args] of db.item.count.mock.calls)
      expect(args).toEqual({ where: { shopId: 's1' } });
  });

  it("an item with sizes takes its cheapest size's price, and sizes are saved (14 Dec 2026)", async () => {
    const tea = {
      ...item,
      name: 'Tea powder',
      price: null,
      optionNames: ['Size'],
      variants: [
        { options: ['5 kg'], price: 110000, inStock: true },
        { options: ['2 kg'], price: 50000, offerPrice: 45000, inStock: true },
      ],
    };
    await expect(error(service.create('s1', tea))).resolves.toBe('ok');
    expect(argOf<{ data: unknown }>(db.item.create).data).toMatchObject({
      name: 'Tea powder',
      price: 50000,
      offerPrice: 45000,
      optionNames: ['Size'],
    });
    expect(db.itemVariant.create).toHaveBeenCalledTimes(2);
  });

  it('keeps an item a manager removed hidden; other edits still work (A-11)', async () => {
    const removed = { id: 'i1', offerPrice: null, isHidden: true, removedAt: new Date() };
    db.item.findFirst.mockResolvedValueOnce(removed);
    await expect(error(service.replace('s1', 'i1', item))).resolves.toMatchObject({
      code: ErrorCode.CONTENT_REMOVED,
    });
    expect(db.item.update).not.toHaveBeenCalled();

    db.item.findFirst.mockResolvedValueOnce(removed);
    db.item.update.mockResolvedValueOnce(await db.item.create());
    const edit = { ...item, name: 'Glass bangles', isHidden: true };
    await expect(error(service.replace('s1', 'i1', edit))).resolves.toBe('ok');
  });

  it('a 5-post shop with a Delivery package takes orders, so it can add items', async () => {
    pkg = 'starter_delivery';
    shop = { planCode: 'starter', deliveryAddonUntil: addonValid(), deliveryEnabled: true };
    await expect(error(service.create('s1', item))).resolves.toBe('ok');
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
    await expect(service.list('s1')).resolves.toEqual({
      items: [],
      page: 1,
      hasMore: false,
      total: 0,
      limit: 50,
      itemsEnabled: false,
    });
    await expect(
      error(service.createUpload('s1', { kind: 'poster', contentType: 'image/jpeg', size: 10 })),
    ).resolves.toBe('ok');
  });

  it('ordersAccess explains what is missing, in order', () => {
    const on = { deliveryAddonUntil: addonValid(), deliveryEnabled: true };
    expect(ordersAccess(on)).toEqual({ takesOrders: true, reason: null });
    expect(ordersAccess({ ...on, deliveryAddonUntil: null }).reason).toBe('addon');
    expect(ordersAccess({ ...on, deliveryEnabled: false }).reason).toBe('delivery_off');
  });

  it('stops at the package limit: Basic + Delivery lists 50 items', async () => {
    db.item.count.mockResolvedValueOnce(49);
    await expect(error(service.create('s1', item))).resolves.toBe('ok');
    db.item.count.mockResolvedValueOnce(50);
    await expect(error(service.create('s1', item))).resolves.toEqual({
      code: ErrorCode.ITEMS_LIMIT_REACHED,
      details: { limit: 50, count: 50, by: 'package' },
    });
    // An import that would pass the limit is refused whole.
    db.item.count.mockResolvedValueOnce(49);
    await expect(error(service.import('s1', { items: [item, item] }))).resolves.toMatchObject({
      code: ErrorCode.ITEMS_LIMIT_REACHED,
    });
    expect(db.item.createMany).not.toHaveBeenCalled();
  });

  it('Premium + Delivery lists 100 items', async () => {
    pkg = 'premium_delivery';
    db.item.count.mockResolvedValueOnce(99);
    await expect(error(service.create('s1', item))).resolves.toBe('ok');
    db.item.count.mockResolvedValueOnce(100);
    await expect(error(service.create('s1', item))).resolves.toMatchObject({
      details: { limit: 100, by: 'package' },
    });
    await expect(service.list('s1')).resolves.toMatchObject({ limit: 100 });
  });

  it('keeps the maxItemsPerShop setting as the ceiling (LIM-15); over it, items stay but none are added', async () => {
    maxItemsPerShop = 40;
    db.item.count.mockResolvedValueOnce(39);
    await expect(error(service.create('s1', item))).resolves.toBe('ok');
    db.item.count.mockResolvedValueOnce(45);
    await expect(error(service.create('s1', item))).resolves.toEqual({
      code: ErrorCode.ITEMS_LIMIT_REACHED,
      details: { limit: 40, count: 45, by: 'platform' },
    });
    db.item.count.mockResolvedValueOnce(45);
    await expect(service.list('s1')).resolves.toMatchObject({ total: 45, limit: 40 });
  });

  it('gives the ceiling while a package without Delivery still has Delivery on (an upgrade overlap)', async () => {
    pkg = 'premium';
    db.item.count.mockResolvedValueOnce(500);
    await expect(error(service.create('s1', item))).resolves.toBe('ok');
    await expect(service.list('s1')).resolves.toMatchObject({ limit: 2000 });
  });

  it('lists a page at a time and says when there is more', async () => {
    const ids = Array.from({ length: ITEM_LIMITS.PAGE_SIZE + 1 }, (_, i) => ({ id: `i${i}` }));
    db.$queryRaw.mockResolvedValueOnce(ids);
    db.item.count.mockResolvedValueOnce(120);
    const page = await service.list('s1', 1);
    expect(page).toMatchObject({ page: 1, hasMore: true, total: 120 });
    expect(db.item.findMany).toHaveBeenCalledWith({
      where: { id: { in: ids.slice(0, ITEM_LIMITS.PAGE_SIZE).map((r) => r.id) } },
      include: { variants: { orderBy: { sortOrder: 'asc' } } },
    });
  });
});
