import { Injectable } from '@nestjs/common';
import { GST_PERCENT, type PlanList, QUEUE_PACK_SIZE, QUEUE_PACKS_MAX } from '@adsapp/shared';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { toPublicPackage, toPublicPlan } from './billing.mapper';
import { RazorpayClient } from './razorpay.client';

/** Plan levels and the packages on sale (A-09), for the upgrade screen. */
@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly settings: SettingsService,
  ) {}

  async publicList(): Promise<PlanList> {
    const [plans, packages, { queuePackPriceMonthly }] = await Promise.all([
      this.prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.prisma.package.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        include: { plan: { select: { code: true } } },
      }),
      this.settings.get(),
    ]);
    return {
      plans: plans.map(toPublicPlan),
      packages: packages.map(toPublicPackage),
      gstPercent: GST_PERCENT,
      queuePack: {
        size: QUEUE_PACK_SIZE,
        priceMonthly: queuePackPriceMonthly,
        maxPacks: queuePackPriceMonthly > 0 ? QUEUE_PACKS_MAX : 0,
      },
      paymentsEnabled: this.razorpay.enabled,
    };
  }
}
