import { HttpStatus, Injectable } from '@nestjs/common';
import {
  bannerLimitFor,
  type BillingOverview,
  type Checkout,
  ErrorCode,
  PACKAGE_DEFAULTS,
  type PackageFeature,
  packagePriceWithPacks,
  packageRank,
  type PlanCode,
  QUEUE_PACK_SIZE,
  queuePacksAllowed,
  PLAN_LEVEL_NAMES,
  type ShopPayment,
  type SubscriptionSummary,
  type verifyPaymentSchema,
  withGst,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { bannerSlotsWhere, offerSlotsWhere } from '../catalog/plan-limit.service';
import { ordersThisMonth } from '../orders/order-quota';
import { shopSuspended } from '../shops/shop-errors';
import { subscriptionFacts } from './billing-facts';
import { BillingSyncService } from './billing-sync.service';
import { effectiveBilling, fromUnix, type SubscriptionFacts } from './billing-rules';
import {
  type PackageRow,
  toPublicPackage,
  toPublicPlan,
  toShopPayment,
  toSubscriptionSummary,
} from './billing.mapper';
import { CheckoutService } from './checkout.service';
import { paymentsUnavailable, RazorpayClient } from './razorpay.client';
import { RemoteCancelService } from './remote-cancel.service';
import { SubscriptionEventsService } from './subscription-events.service';

type Verify = z.output<typeof verifyPaymentSchema>;

/** Package with its level, for the billing screen. */
const packageInclude = {
  plan: { select: { code: true, name: true } },
} satisfies Prisma.PackageInclude;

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
  startsAt: true,
  queuePacks: true,
  plan: { select: { code: true } },
  package: { select: { code: true, name: true } },
} satisfies Prisma.SubscriptionSelect;

/**
 * The owner's "Plan & billing" (S-04): see the package, its limits and usage,
 * buy a package through Razorpay (one subscription, one fixed monthly price),
 * confirm the checkout, cancel at the end of the paid month, and see payments
 * with their GST invoices.
 *
 * Switching packages (no proration in the MVP):
 *  - to a higher package: it starts as soon as it is paid and the old
 *    subscription ends then;
 *  - to a lower package (audit B3): it starts when the paid month of the
 *    current one ends. Once its checkout is authorised the current one is set
 *    to end then; until that moment nothing about the current one changes;
 *  - buying again the package that is set to end ("Resume") starts the new
 *    subscription when the old one ends.
 * A package waiting to start shows as `scheduled`; cancelling stops it too (B4).
 */
@Injectable()
export class SubscriptionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly settings: SettingsService,
    private readonly events: SubscriptionEventsService,
    private readonly sync: BillingSyncService,
    private readonly checkout: CheckoutService,
    private readonly remoteCancel: RemoteCancelService,
  ) {}

  async overview(shopId: string): Promise<BillingOverview> {
    const now = new Date();
    const [shop, settings, facts] = await Promise.all([
      this.prisma.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: {
          deliveryAddonUntil: true,
          appointmentsUntil: true,
          queuePacks: true,
          package: { include: packageInclude },
        },
      }),
      this.settings.get(),
      subscriptionFacts(this.prisma, shopId),
    ]);
    // The shop's package (set by billing sync), else Free.
    const pkg = shop.package ?? (await this.freePackage());
    const eff = effectiveBilling(facts, now, settings.graceDays);
    const [subscription, scheduled, usage] = await Promise.all([
      this.summary(eff.planSubscriptionId),
      this.scheduledSummary(shopId),
      this.usage(shopId, pkg),
    ]);
    return {
      plan: toPublicPlan(pkg.plan),
      package: toPublicPackage(pkg),
      subscription,
      scheduled,
      delivery: feature(shop.deliveryAddonUntil, now),
      appointments: feature(shop.appointmentsUntil, now),
      queuePacks: shop.queuePacks,
      usage,
      paymentsEnabled: this.razorpay.enabled,
    };
  }

  /**
   * Starts a Razorpay subscription for a package (a level plus Appointments
   * and/or Delivery) with `queuePacks` extra appointment queue packs; the
   * browser opens Checkout with it. The price is the package's plus each
   * pack's (`queuePackPriceMonthly`), both read here, never sent by the client.
   * Same package with more packs is an upgrade (now), with fewer a downgrade
   * (when the paid month ends).
   */
  async subscribe(shopId: string, code: string, queuePacks = 0): Promise<Checkout> {
    // Bad input answers 4xx first; "payments off" (503) only for a valid request (TEST-14).
    await this.assertNotSuspended(shopId);
    const pkg = await this.prisma.package.findUnique({
      where: { code },
      include: { plan: { select: { code: true } } },
    });
    if (!pkg?.isActive || pkg.plan.code === 'free' || pkg.priceMonthly <= 0) {
      throw planUnavailable(code);
    }
    const { queuePackPriceMonthly: packPrice } = await this.settings.get();
    if (queuePacks > 0) {
      const allowed = queuePacksAllowed(pkg);
      if (queuePacks > allowed) throw tooManyQueuePacks(allowed);
      if (packPrice <= 0) throw planUnavailable('queue_pack');
    }
    if (!this.razorpay.enabled) throw paymentsUnavailable();

    // One checkout at a time per shop: the decision below reads the current state (B1).
    return this.checkout.locked(shopId, async () => {
      const { graceDays } = await this.settings.get();
      const facts = await subscriptionFacts(this.prisma, shopId);
      const eff = effectiveBilling(facts, new Date(), graceDays);
      const current = facts.find((f) => f.id === eff.planSubscriptionId);
      const scheduled = await this.prisma.subscription.findFirst({
        where: {
          shopId,
          kind: 'plan',
          status: 'pending',
          startsAt: { not: null },
          packageId: pkg.id,
        },
        select: { startsAt: true },
      });
      if (scheduled?.startsAt) throw alreadyScheduled(scheduled.startsAt);

      let startAt: Date | undefined;
      const samePacks = (current?.queuePacks ?? 0) === queuePacks;
      if (current && eff.packageId === pkg.id && samePacks) {
        if (!current.cancelAtPeriodEnd || !current.currentPeriodEnd) throw alreadySubscribed();
        startAt = current.currentPeriodEnd; // resume: start when the ending one ends
      } else if (current?.currentPeriodEnd && isDowngrade(current, pkg, queuePacks)) {
        startAt = current.currentPeriodEnd; // B3: keep what was paid for until the month ends
      }

      const amount = withGst(packagePriceWithPacks(pkg.priceMonthly, queuePacks, packPrice));
      const razorpayPlanId = await this.checkout.razorpayPlanWithPacks(pkg, queuePacks, amount);
      const extra = queuePacks > 0 ? ` + ${queuePacks * QUEUE_PACK_SIZE} queues` : '';
      return this.checkout.start(shopId, {
        planId: pkg.planId,
        packageId: pkg.id,
        queuePacks,
        amount,
        razorpayPlanId,
        description: `Adsapp ${pkg.name}${extra}, monthly`,
        notes: { package: code, queuePacks: String(queuePacks) },
        startAt,
      });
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
    // "authenticated" = set up for a later start (downgrade or resume): scheduled
    // now, activated by Razorpay's first charge.
    if (remote.status === 'authenticated') {
      await this.events.markScheduled(sub.id, fromUnix(remote.start_at));
    }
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
   * Stops renewal: the package runs to the end of the paid month, then the
   * shop drops to Free. A package scheduled to start later is cancelled too
   * (B4), so nothing more is charged.
   */
  async cancel(shopId: string): Promise<BillingOverview> {
    const scheduled = await this.prisma.subscription.findMany({
      where: { shopId, kind: 'plan', status: 'pending', startsAt: { not: null } },
      select: { id: true, razorpaySubscriptionId: true },
    });
    const rows = await this.prisma.subscription.findMany({
      where: {
        shopId,
        kind: 'plan',
        status: { in: ['active', 'past_due'] },
        cancelAtPeriodEnd: false,
        razorpaySubscriptionId: { not: null },
      },
      select: { id: true, razorpaySubscriptionId: true },
    });
    if (rows.length === 0 && scheduled.length === 0) {
      throw new AppError(
        ErrorCode.NO_SUBSCRIPTION,
        'There is no renewing package to cancel.',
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
    for (const row of scheduled) {
      await this.prisma.subscription.update({
        where: { id: row.id },
        data: { status: 'cancelled', cancelledAt: new Date() },
      });
      // Never throws: retried by the worker if Razorpay doesn't answer (B2).
      if (row.razorpaySubscriptionId)
        await this.remoteCancel.cancel(row.razorpaySubscriptionId, false);
    }
    await this.sync.sync(shopId);
    return this.overview(shopId);
  }

  async payments(shopId: string): Promise<ShopPayment[]> {
    const rows = await this.prisma.payment.findMany({
      where: { shopId, status: { not: 'created' } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        subscription: {
          select: { plan: { select: { name: true } }, package: { select: { name: true } } },
        },
      },
    });
    return rows.map(toShopPayment);
  }

  /** The Free package row; the seeded defaults if it is missing, so the screen still works. */
  private async freePackage(): Promise<PackageRow & { plan: { name: string } }> {
    const row = await this.prisma.package.findUnique({
      where: { code: 'free' },
      include: packageInclude,
    });
    if (row) return row;
    const d = PACKAGE_DEFAULTS.find((p) => p.code === 'free')!;
    const { planCode: _level, ...rest } = d;
    return {
      ...rest,
      id: d.code,
      planId: 'free',
      priceMonthly: 0,
      razorpayPlanId: null,
      isActive: true,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      plan: { code: 'free', name: PLAN_LEVEL_NAMES.free },
    };
  }

  /** The package waiting to start (B4), if any. */
  private async scheduledSummary(shopId: string): Promise<SubscriptionSummary | null> {
    const row = await this.prisma.subscription.findFirst({
      where: { shopId, kind: 'plan', status: 'pending', startsAt: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: subscriptionSelect,
    });
    return row ? toSubscriptionSummary(row) : null;
  }

  private async summary(id: string | null): Promise<SubscriptionSummary | null> {
    if (!id) return null;
    const row = await this.prisma.subscription.findUnique({
      where: { id },
      select: subscriptionSelect,
    });
    return row ? toSubscriptionSummary(row) : null;
  }

  private async usage(shopId: string, pkg: PackageRow): Promise<BillingOverview['usage']> {
    const [offers, coupons, banners, staff, items, orders] = await Promise.all([
      this.prisma.offer.count({ where: offerSlotsWhere(shopId) }),
      this.prisma.coupon.count({
        where: {
          shopId,
          isActive: true,
          expiresAt: { gt: new Date() },
          offer: { status: { notIn: ['ended', 'removed'] } },
        },
      }),
      this.prisma.banner.count({ where: bannerSlotsWhere(shopId) }),
      this.prisma.shopStaff.count({ where: { shopId, disabledAt: null } }),
      this.prisma.item.count({ where: { shopId } }),
      ordersThisMonth(this.prisma, shopId),
    ]);
    return {
      offers: { used: offers, limit: pkg.maxOffers },
      coupons: { used: coupons, limit: pkg.maxCoupons },
      banners: { used: banners, limit: bannerLimitFor(pkg.plan.code, pkg.maxBanners) },
      staff: { used: staff, limit: pkg.maxStaff },
      items: { used: items, limit: pkg.includesDelivery ? pkg.maxItems : 0 },
      orders: { used: orders, limit: pkg.includesDelivery ? pkg.maxOrdersMonthly : 0 },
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

function alreadySubscribed(): AppError {
  return new AppError(
    ErrorCode.ALREADY_SUBSCRIBED,
    'Your shop already has this package.',
    HttpStatus.CONFLICT,
    { kind: 'plan' },
  );
}

function alreadyScheduled(startsAt: Date): AppError {
  const day = startsAt.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
  });
  return new AppError(
    ErrorCode.ALREADY_SUBSCRIBED,
    `This package already starts on ${day}.`,
    HttpStatus.CONFLICT,
    { kind: 'plan', startsAt: startsAt.toISOString() },
  );
}

/** A lower package than the current one (packageRank: level, then Delivery, then Appointments). */
function tooManyQueuePacks(allowed: number): AppError {
  return new AppError(
    ErrorCode.VALIDATION_FAILED,
    allowed === 0
      ? 'Extra queues can only be added to a package with Appointments that has room for more.'
      : `At most ${allowed * QUEUE_PACK_SIZE} extra queues with this package.`,
    HttpStatus.BAD_REQUEST,
    { issues: [{ path: 'queuePacks', message: `At most ${allowed}` }] },
  );
}

/** Lower package, or the same package with fewer queue packs. */
function isDowngrade(
  current: SubscriptionFacts,
  pkg: { includesAppointments: boolean; includesDelivery: boolean; plan: { code: string } },
  queuePacks: number,
): boolean {
  const next = packageRank({
    planCode: pkg.plan.code as PlanCode,
    includesAppointments: pkg.includesAppointments,
    includesDelivery: pkg.includesDelivery,
  });
  const now = packageRank({
    planCode: current.planCode ?? 'free',
    includesAppointments: current.includesAppointments ?? false,
    includesDelivery: current.includesDelivery ?? false,
  });
  return next < now || (next === now && queuePacks < (current.queuePacks ?? 0));
}

function feature(until: Date | null, now: Date): PackageFeature {
  const active = !!until && until > now;
  return { active, activeUntil: active ? until.toISOString() : null };
}
