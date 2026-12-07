import { Injectable } from '@nestjs/common';
import { GST_PERCENT, type PlanList } from '@adsapp/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { toPublicPackage, toPublicPlan } from './billing.mapper';
import { RazorpayClient } from './razorpay.client';

/** Plan levels and the packages on sale (A-09), for the upgrade screen. */
@Injectable()
export class PlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
  ) {}

  async publicList(): Promise<PlanList> {
    const [plans, packages] = await Promise.all([
      this.prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.prisma.package.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
        include: { plan: { select: { code: true } } },
      }),
    ]);
    return {
      plans: plans.map(toPublicPlan),
      packages: packages.map(toPublicPackage),
      gstPercent: GST_PERCENT,
      paymentsEnabled: this.razorpay.enabled,
    };
  }
}
