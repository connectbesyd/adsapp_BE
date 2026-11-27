import { Injectable, Logger } from '@nestjs/common';
import type { PlanCode } from '@adsapp/shared';
import { logActivity } from '../../common/activity-log/activity-log';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { MailService } from '../../infra/mail/mail.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { applyStaffPlanLimit } from '../shops/staff.service';
import { effectiveBilling, type SubscriptionFacts } from './billing-rules';

type Tx = Prisma.TransactionClient;

/** Offers paused because the plan ended carry this reason, so they resume on renewal. */
export const PLAN_LAPSED_REASON = 'Paused because the plan ended. It comes back when you renew.';

export interface SyncResult {
  from: PlanCode;
  to: PlanCode;
  addonBefore: Date | null;
  addonAfter: Date | null;
}

const PLAN_NAMES: Record<PlanCode, string> = { free: 'Free', basic: 'Basic', premium: 'Premium' };

/**
 * Keeps a shop in step with its subscriptions (S-04). Shop.planCode and
 * Shop.deliveryAddonUntil are derived from the subscription rows (see
 * billing-rules.ts) here and only here. When the plan changes:
 *  - staff logins over the new limit are disabled, or re-enabled (S-18);
 *  - dropping to Free pauses the shop's live offers (offers need a paid plan),
 *    and a paid plan again resumes the offers paused for that reason;
 *  - the Delivery add-on is separate and doesn't change (every plan can have it);
 *  - the change is logged and the owner is told.
 * Lowered limits never delete anything: extra live offers and coupons stay,
 * only new ones are blocked (A-09).
 */
@Injectable()
export class BillingSyncService {
  private readonly logger = new Logger(BillingSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notifier: NotifierService,
    private readonly mail: MailService,
  ) {}

  async sync(shopId: string, actorId: string | null = null, now = new Date()): Promise<SyncResult> {
    const { graceDays } = await this.settings.get();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
      const shop = await tx.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { planCode: true, deliveryAddonUntil: true },
      });
      const eff = effectiveBilling(await subscriptionFacts(tx, shopId), now, graceDays);
      const planChanged = eff.planCode !== shop.planCode;
      const addonChanged =
        (eff.deliveryAddonUntil?.getTime() ?? null) !==
        (shop.deliveryAddonUntil?.getTime() ?? null);
      if (planChanged || addonChanged) {
        await tx.shop.update({
          where: { id: shopId },
          data: { planCode: eff.planCode, deliveryAddonUntil: eff.deliveryAddonUntil },
        });
      }
      if (planChanged) {
        await applyStaffPlanLimit(tx, shopId);
        await this.applyOfferRules(tx, shopId, shop.planCode, eff.planCode, now);
        await logActivity(tx, {
          actorId,
          action: 'shop.plan_change',
          targetType: 'shop',
          targetId: shopId,
          before: { planCode: shop.planCode },
          after: { planCode: eff.planCode },
        });
      }
      return {
        from: shop.planCode,
        to: eff.planCode,
        addonBefore: shop.deliveryAddonUntil,
        addonAfter: eff.deliveryAddonUntil,
      };
    });
    await this.tellOwner(shopId, result, now);
    return result;
  }

  private async applyOfferRules(
    tx: Tx,
    shopId: string,
    from: PlanCode,
    to: PlanCode,
    now: Date,
  ): Promise<void> {
    if (to === 'free') {
      const { count } = await tx.offer.updateMany({
        where: { shopId, status: 'active' },
        data: { status: 'paused', statusReason: PLAN_LAPSED_REASON },
      });
      if (count > 0) this.logger.log(`Shop ${shopId} on Free: ${count} offers paused`);
    } else if (from === 'free') {
      await tx.offer.updateMany({
        where: { shopId, status: 'paused', statusReason: PLAN_LAPSED_REASON, validTo: { gt: now } },
        data: { status: 'active', statusReason: null },
      });
    }
  }

  private async tellOwner(shopId: string, r: SyncResult, now: Date): Promise<void> {
    const messages: { title: string; body: string }[] = [];
    if (r.from !== r.to) {
      if (r.to === 'free') {
        messages.push({
          title: `Your ${PLAN_NAMES[r.from]} plan has ended`,
          body: 'Your shop is on Free now: offers are paused and staff logins are off until you renew.',
        });
      } else {
        messages.push({
          title: `${PLAN_NAMES[r.to]} plan active`,
          body: `Your shop is on ${PLAN_NAMES[r.to]}. Add offers and coupons within your plan limits.`,
        });
      }
    }
    // A renewal only moves the date: no message. Started = active now, not before.
    const addonStarted = !!r.addonAfter && !(r.addonBefore && r.addonBefore > now);
    const addonEnded = !!r.addonBefore && !r.addonAfter;
    if (addonStarted) {
      messages.push({
        title: 'Delivery add-on active',
        body: 'Set up delivery in your shop profile and switch it on to take orders.',
      });
    } else if (addonEnded) {
      messages.push({
        title: 'Delivery add-on ended',
        body: 'Delivery orders are paused and your items are hidden until you buy the add-on again.',
      });
    }
    if (messages.length === 0) return;

    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { name: true, ownerId: true, owner: { select: { email: true } } },
    });
    if (!shop) return;
    await this.notifier.notify(
      messages.map((m) => ({
        userId: shop.ownerId,
        type: 'system' as const,
        shopId,
        title: m.title,
        body: m.body,
        link: '/shop/billing',
      })),
    );
    if (shop.owner.email) {
      await this.mail
        .send({
          to: shop.owner.email,
          subject: messages.map((m) => m.title).join(' · '),
          text:
            messages.map((m) => `${m.title}\n${m.body}`).join('\n\n') +
            `\n\n— Adsapp (${shop.name})`,
        })
        .catch((error: unknown) => this.logger.warn(`Billing email failed: ${String(error)}`));
    }
  }
}

/** The shop's subscriptions that may give a plan or the add-on now. */
export async function subscriptionFacts(
  db: Tx | PrismaService,
  shopId: string,
): Promise<SubscriptionFacts[]> {
  const rows = await db.subscription.findMany({
    where: { shopId, status: { in: ['active', 'past_due', 'cancelled'] } },
    select: {
      id: true,
      kind: true,
      status: true,
      razorpaySubscriptionId: true,
      currentPeriodEnd: true,
      graceUntil: true,
      cancelAtPeriodEnd: true,
      plan: { select: { code: true } },
    },
  });
  return rows.map((r) => ({ ...r, planCode: r.plan?.code ?? null }));
}
