import {
  DEFAULT_SHOP_TIMINGS,
  ErrorCode,
  isDeliveringAt,
  shopDeliverySchema,
} from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { argOf } from '../../testing/mock-args';
import { ShopDeliveryService } from './shop-delivery.service';

const day = 86_400_000;
const settings = {
  enabled: true,
  radiusM: 3000,
  fee: 3000,
  minOrderValue: 20000,
  freeDeliveryAbove: 50000,
  timeMinMinutes: 30,
  timeMaxMinutes: 45,
  hours: { open: '10:00', close: '20:00' },
};

describe('ShopDeliveryService: settings only after buying the Delivery add-on', () => {
  let shop: Record<string, unknown>;
  let deliveryAddonAllowed: boolean;
  const prisma = {
    shop: { findUniqueOrThrow: jest.fn(() => Promise.resolve(shop)), update: jest.fn() },
    plan: { findUnique: jest.fn(() => Promise.resolve({ deliveryAddonAllowed })) },
  };
  const service = new ShopDeliveryService(prisma as unknown as PrismaService);
  const error = (p: Promise<unknown>) =>
    p.then(() => 'ok').catch((e: AppError) => ({ code: e.code, details: e.details }));
  const base = (extra: Record<string, unknown> = {}) => ({
    status: 'live',
    planCode: 'basic',
    deliveryAddonUntil: null,
    deliveryEnabled: false,
    deliveryRadiusM: null,
    deliveryFee: null,
    minOrderValue: null,
    freeDeliveryAbove: null,
    deliveryTimeMin: null,
    deliveryTimeMax: null,
    deliveryHours: null,
    ...extra,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    shop = base();
    deliveryAddonAllowed = true;
  });

  it('refuses the settings without an active add-on (the app shows "Buy the add-on")', async () => {
    await expect(error(service.update('s1', settings))).resolves.toEqual({
      code: ErrorCode.DELIVERY_ADDON_REQUIRED,
      details: { availableOnPlan: true },
    });
    shop = base({ deliveryAddonUntil: new Date(Date.now() - day) });
    await expect(error(service.update('s1', settings))).resolves.toMatchObject({
      code: ErrorCode.DELIVERY_ADDON_REQUIRED,
    });
    shop = base({ planCode: 'basic' });
    deliveryAddonAllowed = false;
    await expect(error(service.update('s1', settings))).resolves.toEqual({
      code: ErrorCode.DELIVERY_ADDON_REQUIRED,
      details: { availableOnPlan: false },
    });
    expect(prisma.shop.update).not.toHaveBeenCalled();
  });

  it('saves every setting while the add-on is active', async () => {
    shop = base({ deliveryAddonUntil: new Date(Date.now() + day) });
    await service.update('s1', settings);
    expect(argOf(prisma.shop.update)).toMatchObject({
      data: {
        deliveryEnabled: true,
        deliveryRadiusM: 3000,
        deliveryFee: 3000,
        minOrderValue: 20000,
        freeDeliveryAbove: 50000,
        deliveryTimeMin: 30,
        deliveryTimeMax: 45,
        deliveryHours: { open: '10:00', close: '20:00' },
      },
    });
  });

  it('keeps settings but pauses delivery when the add-on has ended', async () => {
    shop = base({
      deliveryAddonUntil: new Date(Date.now() - day),
      deliveryEnabled: true,
      deliveryRadiusM: 3000,
    });
    await expect(service.get('s1')).resolves.toMatchObject({
      addon: { active: false },
      enabled: true,
      live: false,
      radiusM: 3000,
    });
  });

  it('validates the settings (max 30 km, time range)', () => {
    expect(shopDeliverySchema.safeParse({ ...settings, radiusM: 40_000 }).success).toBe(false);
    expect(
      shopDeliverySchema.safeParse({ ...settings, timeMinMinutes: 60, timeMaxMinutes: 30 }).success,
    ).toBe(false);
    expect(
      shopDeliverySchema.safeParse({ ...settings, hours: { open: '20:00', close: '10:00' } })
        .success,
    ).toBe(false);
  });

  it('delivers only while the shop is open and inside its delivery hours (India time)', () => {
    const hours = { open: '10:00', close: '20:00' };
    // 2026-11-18 is a Wednesday; 04:00 UTC = 09:30 IST, 05:00 UTC = 10:30 IST, 15:00 UTC = 20:30 IST.
    expect(isDeliveringAt(DEFAULT_SHOP_TIMINGS, hours, new Date('2026-11-18T04:00:00Z'))).toBe(
      false,
    );
    expect(isDeliveringAt(DEFAULT_SHOP_TIMINGS, hours, new Date('2026-11-18T05:00:00Z'))).toBe(
      true,
    );
    expect(isDeliveringAt(DEFAULT_SHOP_TIMINGS, hours, new Date('2026-11-18T15:00:00Z'))).toBe(
      false,
    );
    expect(isDeliveringAt(DEFAULT_SHOP_TIMINGS, null, new Date('2026-11-18T04:00:00Z'))).toBe(true);
  });
});
