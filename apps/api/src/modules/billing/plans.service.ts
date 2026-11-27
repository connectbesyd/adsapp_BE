import { Injectable } from '@nestjs/common';
import { GST_PERCENT, type PlanList, withGst } from '@adsapp/shared';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { toPublicPlan } from './billing.mapper';
import { RazorpayClient } from './razorpay.client';

/** The public plan list (A-09) for the upgrade screen. */
@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly razorpay: RazorpayClient,
  ) {}

  async publicList(): Promise<PlanList> {
    const [plans, settings] = await Promise.all([
      this.prisma.plan.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'asc' } }),
      this.settings.get(),
    ]);
    return {
      plans: plans.map(toPublicPlan),
      deliveryAddon: {
        priceMonthly: settings.deliveryAddonPrice,
        priceWithGst: withGst(settings.deliveryAddonPrice),
      },
      gstPercent: GST_PERCENT,
      paymentsEnabled: this.razorpay.enabled,
    };
  }
}
