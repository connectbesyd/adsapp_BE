import { Injectable, Logger } from '@nestjs/common';
import { PLAN_LEVEL_NAMES, type PlanCode } from '@adsapp/shared';
import { logActivity } from '../../common/activity-log/activity-log';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { MailService } from '../../infra/mail/mail.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { applyQueuePlanLimit } from '../appointments/appointment-queues';
import { applyStaffPlanLimit } from '../shops/staff.service';
import { billingChanges, packageFor, subscriptionFacts } from './billing-facts';
import { effectiveBilling } from './billing-rules';

type Tx = Prisma.TransactionClient;

/** Offers paused because the plan ended carry this reason, so they resume on renewal. */
export const PLAN_LAPSED_REASON = 'Paused because the plan ended. It comes back when you renew.';

export interface SyncResult {
  from: PlanCode;
  to: PlanCode;
  /** Package names before and after (null = none set), and whether the package changed. */
  packageFrom: string | null;
  packageTo: string | null;
  packageChanged: boolean;
  /** Delivery (Shop.deliveryAddonUntil) before and after. */
  addonBefore: Date | null;
  addonAfter: Date | null;
  /** Appointments (Shop.appointmentsUntil) before and after. */
  appointmentsBefore: Date | null;
  appointmentsAfter: Date | null;
}

/**
 * Keeps a shop in step with its subscriptions (S-04). Shop.planCode,
 * Shop.packageId, Shop.deliveryAddonUntil and Shop.appointmentsUntil are
 * derived from the subscription rows, i.e. the package being paid for (see
 * billing-rules.ts), here and only here. When the package changes, staff
 * logins over its limit are disabled, or re-enabled (S-18). When the level
 * changes:
 *  - dropping to Free pauses the shop's live offers (offers need a paid plan),
 *    and a paid plan again resumes the offers paused for that reason;
 *  - the change is logged and the owner is told.
 * When Delivery or Appointments starts or ends the owner is told; tokens
 * already given out stay valid after Appointments ends.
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
        select: {
          planCode: true,
          packageId: true,
          package: { select: { name: true } },
          deliveryAddonUntil: true,
          appointmentsUntil: true,
          queuePacks: true,
        },
      });
      const eff = effectiveBilling(await subscriptionFacts(tx, shopId), now, graceDays);
      const pkg = await packageFor(tx, eff.packageId, eff.planCode);
      const { planChanged, packageChanged, queuePacksChanged, any } = billingChanges(
        shop,
        eff,
        pkg?.id ?? null,
      );
      if (any) {
        await tx.shop.update({
          where: { id: shopId },
          data: {
            planCode: eff.planCode,
            packageId: pkg?.id ?? null,
            deliveryAddonUntil: eff.deliveryAddonUntil,
            appointmentsUntil: eff.appointmentsUntil,
            queuePacks: eff.queuePacks,
          },
        });
      }
      if (planChanged || packageChanged) await applyStaffPlanLimit(tx, shopId);
      if (planChanged || packageChanged || queuePacksChanged) {
        await applyQueuePlanLimit(tx, shopId);
      }
      if (packageChanged && !planChanged) {
        await logActivity(tx, {
          actorId,
          action: 'shop.package_change',
          targetType: 'shop',
          targetId: shopId,
          before: { packageId: shop.packageId },
          after: { packageId: pkg?.id ?? null },
        });
      }
      if (planChanged) {
        await this.applyOfferRules(tx, shopId, shop.planCode, eff.planCode, now);
        await logActivity(tx, {
          actorId,
          action: 'shop.plan_change',
          targetType: 'shop',
          targetId: shopId,
          before: { planCode: shop.planCode, packageId: shop.packageId },
          after: { planCode: eff.planCode, packageId: pkg?.id ?? null },
        });
      }
      return {
        from: shop.planCode,
        to: eff.planCode,
        packageFrom: shop.package?.name ?? null,
        packageTo: pkg?.name ?? null,
        packageChanged,
        addonBefore: shop.deliveryAddonUntil,
        addonAfter: eff.deliveryAddonUntil,
        appointmentsBefore: shop.appointmentsUntil,
        appointmentsAfter: eff.appointmentsUntil,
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
    const fromName = r.packageFrom ?? PLAN_LEVEL_NAMES[r.from];
    const toName = r.packageTo ?? PLAN_LEVEL_NAMES[r.to];
    if (r.to === 'free' && r.from !== 'free') {
      messages.push({
        title: `Your ${fromName} package has ended`,
        body: 'Your shop is on Free now: offers are paused and staff logins are off until you renew.',
      });
    } else if (r.to !== 'free' && (r.from !== r.to || r.packageChanged)) {
      messages.push({
        title: `${toName} package active`,
        body: `Your shop is on ${toName}. Add offers and coupons within your package limits.`,
      });
    }
    // A renewal only moves the date: no message. Started = active now, not before.
    const started = (before: Date | null, after: Date | null) =>
      !!after && !(before && before > now);
    const ended = (before: Date | null, after: Date | null) => !!before && !after;
    if (started(r.addonBefore, r.addonAfter)) {
      messages.push({
        title: 'Delivery active',
        body: 'Set up delivery in your shop profile and switch it on to take orders.',
      });
    } else if (ended(r.addonBefore, r.addonAfter)) {
      messages.push({
        title: 'Delivery ended',
        body: 'Delivery orders are paused and your items are hidden until you choose a package with Delivery again.',
      });
    }
    if (started(r.appointmentsBefore, r.appointmentsAfter)) {
      messages.push({
        title: 'Appointments active',
        body: 'Set up your sessions and switch bookings on so customers can book tokens.',
      });
    } else if (ended(r.appointmentsBefore, r.appointmentsAfter)) {
      messages.push({
        title: 'Appointments ended',
        body: 'New bookings are off. Tokens already given out stay valid. Choose a package with Appointments to take bookings again.',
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
