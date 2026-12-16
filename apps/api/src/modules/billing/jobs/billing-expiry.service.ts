import { Injectable, Logger } from '@nestjs/common';
import { SettingsService } from '../../../common/settings/settings.service';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import {
  billingChanges,
  pickPackage,
  type StoredBilling,
  subscriptionFactsByShop,
} from '../billing-facts';
import { effectiveBilling } from '../billing-rules';
import { BillingSyncService } from '../billing-sync.service';

/** Shops checked per subscription query. */
const CHUNK = 1000;

/**
 * Every 15 minutes (worker): plans and add-ons end on time even when no
 * webhook arrives. Manual grants past their end and past-due subscriptions
 * past their grace become `expired`; then every shop with subscriptions that
 * is on a paid plan, or has an add-on date, is checked, and the ones whose
 * billing changed are synced, which drops lapsed shops to Free (staff
 * disabled, offers paused) and clears an ended add-on.
 *
 * The check is in bulk (one subscription query per 1,000 shops, the same
 * rules and comparison as sync, no transaction), because in any 15 minutes
 * only a few shops change: a full sync of every shop would cost ~7 queries
 * and a row lock each for nothing. Sync re-checks under its lock, so it stays
 * the only writer.
 */
@Injectable()
export class BillingExpiryService {
  private readonly logger = new Logger(BillingExpiryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: BillingSyncService,
    private readonly settings: SettingsService,
  ) {}

  async run(
    now = new Date(),
  ): Promise<{ expired: number; checked: number; synced: number; changed: number }> {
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
        OR: [
          { planCode: { not: 'free' } },
          { deliveryAddonUntil: { not: null } },
          { appointmentsUntil: { not: null } },
        ],
        subscriptions: { some: {} },
      },
      select: {
        id: true,
        planCode: true,
        packageId: true,
        deliveryAddonUntil: true,
        appointmentsUntil: true,
        queuePacks: true,
      },
    });
    const due = await this.dueForSync(shops, now);
    let changed = 0;
    for (const shopId of due) {
      try {
        const r = await this.sync.sync(shopId, null, now);
        if (
          r.from !== r.to ||
          r.addonBefore?.getTime() !== r.addonAfter?.getTime() ||
          r.appointmentsBefore?.getTime() !== r.appointmentsAfter?.getTime()
        ) {
          changed++;
        }
      } catch (error) {
        this.logger.error(`Billing sync of shop ${shopId} failed: ${String(error)}`);
      }
    }
    const expired = manual.count + lapsed.count;
    if (expired > 0 || changed > 0) {
      this.logger.log(
        `${expired} subscriptions expired; ${changed} of ${shops.length} shops changed`,
      );
    }
    return { expired, checked: shops.length, synced: due.length, changed };
  }

  /** The shops whose stored billing no longer matches their subscriptions. No writes. */
  private async dueForSync(
    shops: ({ id: string } & StoredBilling)[],
    now: Date,
  ): Promise<string[]> {
    if (shops.length === 0) return [];
    const [{ graceDays }, packages] = await Promise.all([
      this.settings.get(),
      this.prisma.package.findMany({ select: { id: true, code: true } }),
    ]);
    const due: string[] = [];
    for (let i = 0; i < shops.length; i += CHUNK) {
      const chunk = shops.slice(i, i + CHUNK);
      const facts = await subscriptionFactsByShop(
        this.prisma,
        chunk.map((s) => s.id),
      );
      for (const shop of chunk) {
        const eff = effectiveBilling(facts.get(shop.id) ?? [], now, graceDays);
        const pkg = pickPackage(packages, eff.packageId, eff.planCode);
        if (billingChanges(shop, eff, pkg?.id ?? null).any) due.push(shop.id);
      }
    }
    return due;
  }
}
