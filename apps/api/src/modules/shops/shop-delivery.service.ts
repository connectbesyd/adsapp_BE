import { HttpStatus, Injectable } from '@nestjs/common';
import {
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
    const hours = deliveryHoursSchema.safeParse(shop.deliveryHours);
    return {
      addon: {
        active: deliveryAddonActive(shop),
        activeUntil: shop.deliveryAddonUntil?.toISOString() ?? null,
        // Every level has a package with Delivery, so it can always be chosen.
        availableOnPlan: true,
      },
      enabled: shop.deliveryEnabled,
      live: shopTakesOrders(shop),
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
    if (!deliveryAddonActive(shop)) {
      throw new AppError(
        ErrorCode.DELIVERY_ADDON_REQUIRED,
        'Delivery settings open once your package includes Delivery.',
        HttpStatus.FORBIDDEN,
        { availableOnPlan: true },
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
}
