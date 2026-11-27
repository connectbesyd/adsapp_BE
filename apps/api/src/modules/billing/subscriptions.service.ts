import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type BillingOverview,
  type Checkout,
  DEFAULT_PLAN_LIMITS,
  ErrorCode,
  type PaidPlanCode,
  PLAN_RANK,
  type ShopPayment,
  type SubscriptionSummary,
  type verifyPaymentSchema,
  withGst,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import type { Plan, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { offerSlotsWhere } from '../catalog/plan-limit.service';
import { shopSuspended } from '../shops/shop-errors';
import { subscriptionFacts } from './billing-sync.service';
import { BillingSyncService } from './billing-sync.service';
import { effectiveBilling, fromUnix, grantEnd } from './billing-rules';
import { toPublicPlan, toShopPayment, toSubscriptionSummary } from './billing.mapper';
import { paymentsUnavailable, RazorpayClient } from './razorpay.client';
import { SubscriptionEventsService } from './subscription-events.service';

type Verify = z.output<typeof verifyPaymentSchema>;
type Kind = 'plan' | 'delivery_addon';

/** Monthly renewals before a subscription completes (10 years; renews until cancelled). */
const TOTAL_CYCLES = 120;
/** Razorpay plan of the Delivery add-on: { id, amount } (a new one when the price changes). */
const ADDON_PLAN_KEY = 'billing.addon_razorpay_plan';

const subscriptionSelect = {
  id: true,
  kind: true,
  status: true,
  amount: true,
  razorpaySubscriptionId: true,
  currentPeriodStart: true,
  currentPeriodEnd: true,
  graceUntil: true,
  cancelAtPeriodEnd: true,
  plan: { select: { code: true } },
} satisfies Prisma.SubscriptionSelect;

/**
 * The owner's "Plan & billing" (S-04): see the plan and usage, subscribe to
 * Basic or Premium or the Delivery add-on through Razorpay, confirm the
 * checkout, cancel at the end of the paid month, and see payments with
 * their GST invoices.
 *
 * Switching plans: the new plan starts as soon as it is paid and the old
 * subscription ends then (no proration in the MVP). Subscribing again to the
 * plan that is set to end starts the new subscription when the old one ends.
 */
@Injectable()
export class SubscriptionsService {
  private readonly logger = new Logger(SubscriptionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly settings: SettingsService,
    private readonly events: SubscriptionEventsService,
    private readonly sync: BillingSyncService,
  ) {}

  async overview(shopId: string): Promise<BillingOverview> {
    const now = new Date();
    const [shop, settings, facts] = await Promise.all([
      this.prisma.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { planCode: true, deliveryAddonUntil: true },
      }),
      this.settings.get(),
      subscriptionFacts(this.prisma, shopId),
    ]);
    const plan = await this.planRow(shop.planCode);
    const eff = effectiveBilling(facts, now, settings.graceDays);
    const addon = facts
      .filter((f) => f.kind === 'delivery_addon' && (grantEnd(f, settings.graceDays) ?? now) > now)
      .sort(
        (a, b) => (b.currentPeriodEnd?.getTime() ?? 0) - (a.currentPeriodEnd?.getTime() ?? 0),
      )[0];
    const [planSub, addonSub, usage] = await Promise.all([
      this.summary(eff.planSubscriptionId),
      this.summary(addon?.id ?? null),
      this.usage(shopId, plan),
    ]);
    const addonActive = !!shop.deliveryAddonUntil && shop.deliveryAddonUntil > now;
    return {
      plan: toPublicPlan(plan),
      subscription: planSub,
      deliveryAddon: {
        availableOnPlan: plan.deliveryAddonAllowed,
        active: addonActive,
        activeUntil: addonActive ? shop.deliveryAddonUntil!.toISOString() : null,
        subscription: addonSub,
        priceWithGst: withGst(settings.deliveryAddonPrice),
      },
      usage,
      paymentsEnabled: this.razorpay.enabled,
    };
  }

  /** Starts a Razorpay subscription for Basic or Premium; the browser opens Checkout with it. */
  async subscribe(shopId: string, code: PaidPlanCode): Promise<Checkout> {
    if (!this.razorpay.enabled) throw paymentsUnavailable();
    await this.assertNotSuspended(shopId);
    const plan = await this.prisma.plan.findUnique({ where: { code } });
    if (!plan?.isActive || plan.priceMonthly <= 0) throw planUnavailable(code);

    const { graceDays } = await this.settings.get();
    const facts = await subscriptionFacts(this.prisma, shopId);
    const eff = effectiveBilling(facts, new Date(), graceDays);
    const current = facts.find((f) => f.id === eff.planSubscriptionId);
    let startAt: Date | undefined;
    if (current && eff.planCode === code) {
      if (!current.cancelAtPeriodEnd || !current.currentPeriodEnd) throw alreadySubscribed('plan');
      startAt = current.currentPeriodEnd; // resume: start when the ending one ends
    }

    const razorpayPlanId = await this.razorpayPlanForPlan(plan);
    return this.start(shopId, 'plan', {
      planId: plan.id,
      amount: withGst(plan.priceMonthly),
      razorpayPlanId,
      description: `Adsapp ${plan.name} plan, monthly`,
      notes: { plan: code },
      startAt,
    });
  }

  /**
   * The Delivery add-on: its own monthly subscription, separate from the plan.
   * Any plan whose `deliveryAddonAllowed` is on can buy it (all are by default, Free included).
   */
  async subscribeAddon(shopId: string): Promise<Checkout> {
    if (!this.razorpay.enabled) throw paymentsUnavailable();
    await this.assertNotSuspended(shopId);
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { planCode: true },
    });
    const plan = await this.planRow(shop.planCode);
    if (!plan.deliveryAddonAllowed) {
      throw new AppError(
        ErrorCode.ADDON_NEEDS_PLAN,
        "The Delivery add-on isn't available on your plan.",
        HttpStatus.FORBIDDEN,
      );
    }
    const { deliveryAddonPrice, graceDays } = await this.settings.get();
    if (deliveryAddonPrice <= 0) throw planUnavailable('delivery_addon');

    const now = new Date();
    const current = (await subscriptionFacts(this.prisma, shopId))
      .filter((f) => f.kind === 'delivery_addon' && (grantEnd(f, graceDays) ?? now) > now)
      .sort(
        (a, b) => (b.currentPeriodEnd?.getTime() ?? 0) - (a.currentPeriodEnd?.getTime() ?? 0),
      )[0];
    let startAt: Date | undefined;
    if (current) {
      if (!current.cancelAtPeriodEnd || !current.currentPeriodEnd) {
        throw alreadySubscribed('delivery_addon');
      }
      startAt = current.currentPeriodEnd;
    }

    const amount = withGst(deliveryAddonPrice);
    return this.start(shopId, 'delivery_addon', {
      planId: null,
      amount,
      razorpayPlanId: await this.razorpayPlanForAddon(amount),
      description: 'Adsapp Delivery add-on, monthly',
      notes: {},
      startAt,
    });
  }

  /**
   * Checkout finished: the signature proves the payment came from Razorpay.
   * The subscription is read back from Razorpay (never trusting the browser)
   * and activated; the webhook later does the same, harmlessly.
   */
  async verify(shopId: string, input: Verify): Promise<BillingOverview> {
    if (!this.razorpay.enabled) throw paymentsUnavailable();
    if (
      !this.razorpay.verifyCheckout(
        input.razorpayPaymentId,
        input.razorpaySubscriptionId,
        input.razorpaySignature,
      )
    ) {
      throw new AppError(
        ErrorCode.PAYMENT_INVALID,
        "We couldn't confirm this payment. If money was taken, it will show here within a few minutes.",
        HttpStatus.BAD_REQUEST,
      );
    }
    const sub = await this.prisma.subscription.findFirst({
      where: { razorpaySubscriptionId: input.razorpaySubscriptionId, shopId },
      select: { id: true },
    });
    if (!sub) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Subscription not found.', HttpStatus.NOT_FOUND);
    }
    const [remote, payment] = await Promise.all([
      this.razorpay.fetchSubscription(input.razorpaySubscriptionId),
      this.razorpay.fetchPayment(input.razorpayPaymentId),
    ]);
    // "authenticated" = mandate set up for a later start (resume): it activates then.
    if (remote.status === 'active') {
      await this.events.activate(
        sub.id,
        { start: fromUnix(remote.current_start), end: fromUnix(remote.current_end) },
        payment.status === 'captured'
          ? {
              razorpayPaymentId: payment.id,
              amount: payment.amount,
              method: payment.method,
              paidAt: new Date(payment.created_at * 1000),
            }
          : null,
      );
    }
    return this.overview(shopId);
  }

  /**
   * Stops renewal: the plan runs to the end of the paid month, then the shop
   * drops to Free; the add-on runs to the end of its month, then orders stop.
   * The two are separate: cancelling one never ends the other.
   */
  async cancel(shopId: string, kind: Kind): Promise<BillingOverview> {
    const rows = await this.prisma.subscription.findMany({
      where: {
        shopId,
        kind,
        status: { in: ['active', 'past_due'] },
        cancelAtPeriodEnd: false,
        razorpaySubscriptionId: { not: null },
      },
      select: { id: true, razorpaySubscriptionId: true },
    });
    if (rows.length === 0) {
      throw new AppError(
        ErrorCode.NO_SUBSCRIPTION,
        kind === 'plan'
          ? 'There is no renewing plan to cancel.'
          : 'There is no renewing Delivery add-on to cancel.',
        HttpStatus.CONFLICT,
      );
    }
    for (const row of rows) {
      await this.razorpay.cancelSubscription(row.razorpaySubscriptionId!, true);
      await this.prisma.subscription.update({
        where: { id: row.id },
        data: { cancelAtPeriodEnd: true },
      });
    }
    await this.sync.sync(shopId);
    return this.overview(shopId);
  }

  async payments(shopId: string): Promise<ShopPayment[]> {
    const rows = await this.prisma.payment.findMany({
      where: { shopId, status: { not: 'created' } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { subscription: { select: { plan: { select: { name: true } } } } },
    });
    return rows.map(toShopPayment);
  }

  /** Creates our row, then the Razorpay subscription carrying our id in its notes. */
  private async start(
    shopId: string,
    kind: Kind,
    s: {
      planId: string | null;
      amount: number;
      razorpayPlanId: string;
      description: string;
      notes: Record<string, string>;
      startAt?: Date;
    },
  ): Promise<Checkout> {
    await this.dropUnfinished(shopId, kind);
    const row = await this.prisma.subscription.create({
      data: { shopId, kind, planId: s.planId, amount: s.amount, razorpayPlanId: s.razorpayPlanId },
      select: { id: true },
    });
    try {
      const remote = await this.razorpay.createSubscription({
        planId: s.razorpayPlanId,
        totalCount: TOTAL_CYCLES,
        notes: { shopId, subscriptionId: row.id, kind, ...s.notes },
        startAt:
          s.startAt && s.startAt.getTime() > Date.now() + 60_000
            ? Math.floor(s.startAt.getTime() / 1000)
            : undefined,
      });
      await this.prisma.subscription.update({
        where: { id: row.id },
        data: { razorpaySubscriptionId: remote.id },
      });
      return {
        subscriptionId: row.id,
        razorpaySubscriptionId: remote.id,
        keyId: this.razorpay.keyId!,
        amount: s.amount,
        description: s.description,
        shortUrl: remote.short_url ?? null,
      };
    } catch (error) {
      await this.prisma.subscription.update({ where: { id: row.id }, data: { status: 'expired' } });
      throw error;
    }
  }

  /** An earlier checkout that was never paid is cancelled, so it can't be paid later by mistake. */
  private async dropUnfinished(shopId: string, kind: Kind): Promise<void> {
    const pending = await this.prisma.subscription.findMany({
      where: { shopId, kind, status: 'pending' },
      select: { id: true, razorpaySubscriptionId: true },
    });
    for (const p of pending) {
      if (p.razorpaySubscriptionId) {
        await this.razorpay
          .cancelSubscription(p.razorpaySubscriptionId, false)
          .catch((error: unknown) =>
            this.logger.warn(`Unpaid subscription ${p.razorpaySubscriptionId}: ${String(error)}`),
          );
      }
      await this.prisma.subscription.update({
        where: { id: p.id },
        data: { status: 'cancelled', cancelledAt: new Date() },
      });
    }
  }

  /** The plan's Razorpay plan; made on first use, and again after a price change (A-09). */
  private async razorpayPlanForPlan(plan: Plan): Promise<string> {
    if (plan.razorpayPlanId) return plan.razorpayPlanId;
    const created = await this.razorpay.createPlan({
      name: `Adsapp ${plan.name}`,
      amount: withGst(plan.priceMonthly),
      notes: { planCode: plan.code },
    });
    const { count } = await this.prisma.plan.updateMany({
      where: { id: plan.id, razorpayPlanId: null, priceMonthly: plan.priceMonthly },
      data: { razorpayPlanId: created.id },
    });
    if (count === 1) return created.id;
    // Someone else stored one meanwhile (or the price changed): use the stored one.
    const fresh = await this.prisma.plan.findUniqueOrThrow({ where: { id: plan.id } });
    return fresh.razorpayPlanId ?? created.id;
  }

  private async razorpayPlanForAddon(amount: number): Promise<string> {
    const stored = await this.settings.read<{ id: string; amount: number }>(ADDON_PLAN_KEY);
    if (stored?.amount === amount) return stored.id;
    const created = await this.razorpay.createPlan({ name: 'Adsapp Delivery add-on', amount });
    await this.settings.write(ADDON_PLAN_KEY, { id: created.id, amount });
    return created.id;
  }

  private async planRow(code: 'free' | 'basic' | 'premium'): Promise<Plan> {
    const plan = await this.prisma.plan.findUnique({ where: { code } });
    if (plan) return plan;
    // Seed missing: fall back to the defaults so the screen still works.
    const d = DEFAULT_PLAN_LIMITS[code];
    return {
      id: code,
      code,
      name: code[0]!.toUpperCase() + code.slice(1),
      priceMonthly: 0,
      ...d,
      priorityRanking: code === 'premium',
      notifyFollowers: code !== 'free',
      allInsights: code !== 'free',
      razorpayPlanId: null,
      isActive: true,
      sortOrder: PLAN_RANK[code],
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
  }

  private async summary(id: string | null): Promise<SubscriptionSummary | null> {
    if (!id) return null;
    const row = await this.prisma.subscription.findUnique({
      where: { id },
      select: subscriptionSelect,
    });
    return row ? toSubscriptionSummary(row) : null;
  }

  private async usage(shopId: string, plan: Plan): Promise<BillingOverview['usage']> {
    const [offers, coupons, staff] = await Promise.all([
      this.prisma.offer.count({ where: offerSlotsWhere(shopId) }),
      this.prisma.coupon.count({
        where: {
          shopId,
          isActive: true,
          expiresAt: { gt: new Date() },
          offer: { status: { notIn: ['ended', 'removed'] } },
        },
      }),
      this.prisma.shopStaff.count({ where: { shopId, disabledAt: null } }),
    ]);
    return {
      offers: { used: offers, limit: plan.maxOffers },
      coupons: { used: coupons, limit: plan.maxCoupons },
      staff: { used: staff, limit: plan.maxStaff },
    };
  }

  private async assertNotSuspended(shopId: string): Promise<void> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { status: true },
    });
    if (shop.status === 'suspended') throw shopSuspended();
  }
}

function planUnavailable(what: string): AppError {
  return new AppError(
    ErrorCode.PLAN_UNAVAILABLE,
    "This can't be bought online right now. Contact Adsapp support.",
    HttpStatus.CONFLICT,
    { plan: what },
  );
}

function alreadySubscribed(kind: Kind): AppError {
  return new AppError(
    ErrorCode.ALREADY_SUBSCRIBED,
    kind === 'plan'
      ? 'Your shop already has this plan.'
      : 'Your shop already has the Delivery add-on.',
    HttpStatus.CONFLICT,
    { kind },
  );
}
