import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { BillingSyncService } from '../billing-sync.service';

/**
 * Every 15 minutes (worker): plans and add-ons end on time even when no
 * webhook arrives. Manual grants past their end and past-due subscriptions
 * past their grace become `expired`; then every shop with subscriptions that
 * is on a paid plan, or has an add-on date, is synced, which drops lapsed
 * shops to Free (staff disabled, offers paused) and clears an ended add-on.
 */
@Injectable()
export class BillingExpiryService {
  private readonly logger = new Logger(BillingExpiryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: BillingSyncService,
  ) {}

  async run(now = new Date()): Promise<{ expired: number; synced: number; changed: number }> {
    const manual = await this.prisma.subscription.updateMany({
      where: { status: 'active', razorpaySubscriptionId: null, currentPeriodEnd: { lte: now } },
      data: { status: 'expired' },
    });
    const lapsed = await this.prisma.subscription.updateMany({
      where: { status: 'past_due', graceUntil: { lte: now } },
      data: { status: 'expired' },
    });

    // Only shops billing manages: a shop whose plan was set by hand (demo data,
    // set up before billing existed) and has no subscription is left alone.
    const shops = await this.prisma.shop.findMany({
      where: {
        OR: [{ planCode: { not: 'free' } }, { deliveryAddonUntil: { not: null } }],
        subscriptions: { some: {} },
      },
      select: { id: true },
    });
    let changed = 0;
    for (const shop of shops) {
      try {
        const r = await this.sync.sync(shop.id, null, now);
        if (r.from !== r.to || r.addonBefore?.getTime() !== r.addonAfter?.getTime()) changed++;
      } catch (error) {
        this.logger.error(`Billing sync of shop ${shop.id} failed: ${String(error)}`);
      }
    }
    const expired = manual.count + lapsed.count;
    if (expired > 0 || changed > 0) {
      this.logger.log(
        `${expired} subscriptions expired; ${changed} of ${shops.length} shops changed`,
      );
    }
    return { expired, synced: shops.length, changed };
  }
}
