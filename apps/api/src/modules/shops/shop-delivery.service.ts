import { HttpStatus, Injectable } from '@nestjs/common';
import {
  DEFAULT_PLAN_LIMITS,
  deliveryAddonActive,
  deliveryHoursSchema,
  type DeliverySettings,
  ErrorCode,
  type shopDeliverySchema,
  shopTakesOrders,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { shopSuspended } from './shop-errors';

type DeliveryInput = z.output<typeof shopDeliverySchema>;

const deliverySelect = {
  status: true,
  planCode: true,
  deliveryAddonUntil: true,
  deliveryEnabled: true,
  deliveryRadiusM: true,
  deliveryFee: true,
  minOrderValue: true,
  freeDeliveryAbove: true,
  deliveryTimeMin: true,
  deliveryTimeMax: true,
  deliveryHours: true,
} as const;

/**
 * Home delivery settings. Orders are delivery only, and only with the
 * Delivery add-on (bought through billing, which sets deliveryAddonUntil).
 * Without an active add-on the settings can't be changed
 * (DELIVERY_ADDON_REQUIRED); settings saved earlier are kept but paused, and
 * come back when the add-on is bought again.
 */
@Injectable()
export class ShopDeliveryService {
  constructor(private readonly prisma: PrismaService) {}

  async get(shopId: string): Promise<DeliverySettings> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: deliverySelect,
    });
    const availableOnPlan = await this.availableOnPlan(shop.planCode);
    const hours = deliveryHoursSchema.safeParse(shop.deliveryHours);
    return {
      addon: {
        active: deliveryAddonActive(shop),
        activeUntil: shop.deliveryAddonUntil?.toISOString() ?? null,
        availableOnPlan,
      },
      enabled: shop.deliveryEnabled,
      live: shopTakesOrders({ deliveryAddonAllowed: availableOnPlan }, shop),
      radiusM: shop.deliveryRadiusM,
      fee: shop.deliveryFee,
      minOrderValue: shop.minOrderValue,
      freeDeliveryAbove: shop.freeDeliveryAbove,
      timeMinMinutes: shop.deliveryTimeMin,
      timeMaxMinutes: shop.deliveryTimeMax,
      hours: hours.success ? hours.data : null,
    };
  }

  async update(shopId: string, input: DeliveryInput): Promise<DeliverySettings> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: deliverySelect,
    });
    if (shop.status === 'suspended') throw shopSuspended();
    const availableOnPlan = await this.availableOnPlan(shop.planCode);
    if (!availableOnPlan || !deliveryAddonActive(shop)) {
      throw new AppError(
        ErrorCode.DELIVERY_ADDON_REQUIRED,
        availableOnPlan
          ? 'Delivery settings open after you buy the Delivery add-on.'
          : "The Delivery add-on isn't available on your plan.",
        HttpStatus.FORBIDDEN,
        { availableOnPlan },
      );
    }
    await this.prisma.shop.update({
      where: { id: shopId },
      data: {
        deliveryEnabled: input.enabled,
        deliveryRadiusM: input.radiusM,
        deliveryFee: input.fee,
        minOrderValue: input.minOrderValue ?? null,
        freeDeliveryAbove: input.freeDeliveryAbove ?? null,
        deliveryTimeMin: input.timeMinMinutes,
        deliveryTimeMax: input.timeMaxMinutes,
        // No delivery hours = the shop's opening hours.
        deliveryHours: input.hours ?? Prisma.DbNull,
      },
    });
    return this.get(shopId);
  }

  private async availableOnPlan(code: 'free' | 'basic' | 'premium'): Promise<boolean> {
    const plan = await this.prisma.plan.findUnique({
      where: { code },
      select: { deliveryAddonAllowed: true },
    });
    return (plan ?? DEFAULT_PLAN_LIMITS[code]).deliveryAddonAllowed;
  }
}
