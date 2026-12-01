import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type AdminActionResult,
  type adminCancelSubscriptionSchema,
  type AdminPaymentPage,
  type adminPaymentQuerySchema,
  type AdminPlan,
  type AdminPlanList,
  type AdminSubscription,
  type AdminSubscriptionPage,
  type adminSubscriptionQuerySchema,
  ErrorCode,
  type extendSubscriptionSchema,
  type grantSubscriptionSchema,
  type PlanCode,
  type refundSchema,
  type updatePlanSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { ApprovalRequestsService } from '../approvals/approval-requests.service';
import type { RequestUser } from '../auth/decorators';
import { BillingSyncService } from './billing-sync.service';
import { grantEnd } from './billing-rules';
import { toAdminPayment, toAdminPlan, toAdminSubscription } from './billing.mapper';
import { paymentsUnavailable, RazorpayClient } from './razorpay.client';

type UpdatePlan = z.output<typeof updatePlanSchema>;
type SubQuery = z.output<typeof adminSubscriptionQuerySchema>;
type PayQuery = z.output<typeof adminPaymentQuerySchema>;
type Grant = z.output<typeof grantSubscriptionSchema>;
type Extend = z.output<typeof extendSubscriptionSchema>;
type Cancel = z.output<typeof adminCancelSubscriptionSchema>;
type Refund = z.output<typeof refundSchema>;

const DAY = 86_400_000;

const subscriptionInclude = {
  plan: { select: { code: true } },
  shop: { select: { id: true, name: true, slug: true } },
} satisfies Prisma.SubscriptionInclude;

const paymentInclude = {
  shop: { select: { id: true, name: true, slug: true } },
  user: { select: { id: true, name: true } },
  subscription: { select: { plan: { select: { name: true } } } },
} satisfies Prisma.PaymentInclude;

const notFound = (what: string) =>
  new AppError(ErrorCode.NOT_FOUND, `${what} not found.`, HttpStatus.NOT_FOUND);

/**
 * Billing in the admin panel: plans and limits (A-09), subscriptions (A-06),
 * payments and refunds (A-07). Changing money is the super admin's: when an
 * admin or manager extends, cancels or refunds, an approval request is
 * created instead (A-15) and `do*` runs when the super admin approves.
 * Every change is in the activity log with before and after values.
 */
@Injectable()
export class BillingAdminService {
  private readonly logger = new Logger(BillingAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly razorpay: RazorpayClient,
    private readonly sync: BillingSyncService,
    private readonly approvals: ApprovalRequestsService,
  ) {}

  async plans(): Promise<AdminPlanList> {
    const [plans, settings] = await Promise.all([
      this.prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } }),
      this.settings.get(),
    ]);
    return { plans: plans.map(toAdminPlan), settings };
  }

  /**
   * Super admin only. A new price makes a new Razorpay plan for new
   * subscriptions; shops already paying keep their price until they switch.
   * Free stays at ₹0 with 0 offers, coupons and banners, and stays on.
   */
  async updatePlan(
    actorId: string,
    code: PlanCode,
    input: UpdatePlan,
    ip: string | null,
  ): Promise<AdminPlan> {
    if (code === 'free') {
      const bad = (['priceMonthly', 'maxOffers', 'maxCoupons', 'maxBanners'] as const).filter(
        (k) => input[k] !== undefined && input[k] !== 0,
      );
      if (bad.length > 0 || input.isActive === false) {
        throw new AppError(
          ErrorCode.VALIDATION_FAILED,
          'Free stays at ₹0 with no offers, coupons or banners, and can’t be switched off.',
          HttpStatus.BAD_REQUEST,
          {
            issues: [...bad, ...(input.isActive === false ? ['isActive'] : [])].map((path) => ({
              path,
              message: 'Not for Free',
            })),
          },
        );
      }
    }
    const plan = await this.prisma.$transaction(async (tx) => {
      const before = await tx.plan.findUnique({ where: { code } });
      if (!before) throw notFound('Plan');
      const priceChanged =
        input.priceMonthly !== undefined && input.priceMonthly !== before.priceMonthly;
      const after = await tx.plan.update({
        where: { code },
        data: { ...input, ...(priceChanged && { razorpayPlanId: null }) },
      });
      await logActivity(tx, {
        actorId,
        action: 'plan.update',
        targetType: 'plan',
        targetId: code,
        before: pick(before, Object.keys(input)),
        after: pick(after, Object.keys(input)),
        ip,
      });
      return after;
    });
    return toAdminPlan(plan);
  }

  async subscriptions(q: SubQuery): Promise<AdminSubscriptionPage> {
    const now = new Date();
    const where: Prisma.SubscriptionWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.kind && { kind: q.kind }),
      ...(q.shopId && { shopId: q.shopId }),
      ...(q.view === 'payment_failed' && { status: 'past_due' }),
      ...(q.view === 'expiring' && {
        status: { in: ['active', 'past_due'] },
        currentPeriodEnd: { gte: now, lte: new Date(now.getTime() + 7 * DAY) },
      }),
      ...(q.cursor && { id: { lt: q.cursor } }),
    };
    const rows = await this.prisma.subscription.findMany({
      where,
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: subscriptionInclude,
    });
    const page = rows.slice(0, q.limit);
    return {
      subscriptions: page.map(toAdminSubscription),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /** Super admin: a plan or the add-on without Razorpay (before KYC, or goodwill). No renewal. */
  async grant(actorId: string, input: Grant, ip: string | null): Promise<AdminSubscription> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: input.shopId },
      select: { id: true },
    });
    if (!shop) throw notFound('Shop');
    const plan =
      input.kind === 'plan'
        ? await this.prisma.plan.findUnique({ where: { code: input.plan! }, select: { id: true } })
        : null;
    if (input.kind === 'plan' && !plan) throw notFound('Plan');
    const now = new Date();
    const row = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.subscription.create({
        data: {
          shopId: input.shopId,
          kind: input.kind,
          planId: plan?.id ?? null,
          status: 'active',
          activatedAt: now,
          currentPeriodStart: now,
          currentPeriodEnd: new Date(now.getTime() + input.days * DAY),
        },
        include: subscriptionInclude,
      });
      await logActivity(tx, {
        actorId,
        action: 'subscription.grant',
        targetType: 'shop',
        targetId: input.shopId,
        after: {
          subscriptionId: sub.id,
          kind: input.kind,
          plan: input.plan ?? null,
          days: input.days,
          reason: input.reason,
        },
        ip,
      });
      return sub;
    });
    await this.sync.sync(input.shopId, actorId);
    return toAdminSubscription(row);
  }

  async extend(
    actor: RequestUser,
    id: string,
    input: Extend,
    ip: string | null,
  ): Promise<AdminActionResult> {
    await this.loadSubscription(id);
    if (!ApprovalRequestsService.decidesAlone(actor)) {
      return this.approvals.request(
        actor,
        {
          type: 'extend_subscription',
          targetType: 'subscription',
          targetId: id,
          payload: { days: input.days },
          reason: input.reason,
        },
        ip,
      );
    }
    await this.doExtend(actor.id, id, input.days, input.reason, ip);
    return { status: 'done', approvalId: null };
  }

  /**
   * Adds days after the current paid period as a manual period of the same
   * plan (or add-on), so Razorpay's own billing dates are never touched.
   */
  async doExtend(
    actorId: string,
    id: string,
    days: number,
    reason: string,
    ip: string | null = null,
  ): Promise<void> {
    const sub = await this.loadSubscription(id);
    const { graceDays } = await this.settings.get();
    const now = new Date();
    const end = grantEnd({ ...sub, planCode: null }, graceDays);
    const start = end && end > now ? end : now;
    await this.prisma.$transaction(async (tx) => {
      const extra = await tx.subscription.create({
        data: {
          shopId: sub.shopId,
          kind: sub.kind,
          planId: sub.planId,
          status: 'active',
          activatedAt: now,
          currentPeriodStart: start,
          currentPeriodEnd: new Date(start.getTime() + days * DAY),
        },
        select: { id: true, currentPeriodEnd: true },
      });
      await logActivity(tx, {
        actorId,
        action: 'subscription.extend',
        targetType: 'subscription',
        targetId: id,
        before: { until: end?.toISOString() ?? null },
        after: {
          until: extra.currentPeriodEnd?.toISOString() ?? null,
          days,
          reason,
          extensionId: extra.id,
        },
        ip,
      });
    });
    await this.sync.sync(sub.shopId, actorId);
  }

  async cancel(
    actor: RequestUser,
    id: string,
    input: Cancel,
    ip: string | null,
  ): Promise<AdminActionResult> {
    const sub = await this.loadSubscription(id);
    if (sub.status !== 'active' && sub.status !== 'past_due' && sub.status !== 'pending') {
      throw new AppError(
        ErrorCode.NO_SUBSCRIPTION,
        'This subscription has already ended.',
        HttpStatus.CONFLICT,
      );
    }
    if (!ApprovalRequestsService.decidesAlone(actor)) {
      return this.approvals.request(
        actor,
        {
          type: 'cancel_subscription',
          targetType: 'subscription',
          targetId: id,
          payload: { atPeriodEnd: input.atPeriodEnd },
          reason: input.reason,
        },
        ip,
      );
    }
    await this.doCancel(actor.id, id, input.atPeriodEnd, input.reason, ip);
    return { status: 'done', approvalId: null };
  }

  async doCancel(
    actorId: string,
    id: string,
    atPeriodEnd: boolean,
    reason: string,
    ip: string | null = null,
  ): Promise<void> {
    const sub = await this.loadSubscription(id);
    if (sub.razorpaySubscriptionId) {
      await this.razorpay.cancelSubscription(sub.razorpaySubscriptionId, atPeriodEnd);
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.subscription.update({
        where: { id },
        data: atPeriodEnd
          ? { cancelAtPeriodEnd: true }
          : {
              status: 'cancelled',
              cancelledAt: now,
              currentPeriodEnd: now,
              cancelAtPeriodEnd: false,
            },
      });
      await logActivity(tx, {
        actorId,
        action: 'subscription.cancel',
        targetType: 'subscription',
        targetId: id,
        before: { status: sub.status, until: sub.currentPeriodEnd?.toISOString() ?? null },
        after: { atPeriodEnd, reason },
        ip,
      });
    });
    await this.sync.sync(sub.shopId, actorId);
  }

  async payments(q: PayQuery): Promise<AdminPaymentPage> {
    const rows = await this.prisma.payment.findMany({
      where: {
        ...(q.status && { status: q.status }),
        ...(q.purpose && { purpose: q.purpose }),
        ...(q.shopId && { shopId: q.shopId }),
        ...((q.from || q.to) && {
          createdAt: {
            ...(q.from && { gte: new Date(q.from) }),
            ...(q.to && { lte: new Date(q.to) }),
          },
        }),
        ...(q.cursor && { id: { lt: q.cursor } }),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: paymentInclude,
    });
    const page = rows.slice(0, q.limit);
    return {
      payments: page.map(toAdminPayment),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async refund(
    actor: RequestUser,
    id: string,
    input: Refund,
    ip: string | null,
  ): Promise<AdminActionResult> {
    const amount = await this.refundable(id, input.amount);
    if (!ApprovalRequestsService.decidesAlone(actor)) {
      return this.approvals.request(
        actor,
        {
          type: 'refund',
          targetType: 'payment',
          targetId: id,
          payload: { amount },
          reason: input.reason,
        },
        ip,
      );
    }
    await this.doRefund(actor.id, id, amount, input.reason, ip);
    return { status: 'done', approvalId: null };
  }

  /**
   * Refunds through Razorpay; the payment shows it at once (the webhook confirms later).
   * Safe to run again: when saving fails after Razorpay refunded, an approval goes back
   * to the queue. So Razorpay's refunded total is read first, and if Razorpay already
   * refunded more than is saved here, that total is saved and no money is sent again.
   */
  async doRefund(
    actorId: string,
    id: string,
    amount: number | undefined,
    reason: string,
    ip: string | null = null,
  ): Promise<void> {
    if (!this.razorpay.enabled) throw paymentsUnavailable('Refunds need Razorpay to be set up.');
    const value = await this.refundable(id, amount);
    const payment = await this.prisma.payment.findUniqueOrThrow({ where: { id } });
    const remote = await this.razorpay.fetchPayment(payment.razorpayPaymentId!);
    if (remote.amount_refunded > payment.refundedAmount) {
      this.logger.warn(
        `Payment ${id}: Razorpay already refunded ${remote.amount_refunded} paise, saved here was ${payment.refundedAmount}. Saved Razorpay's total; nothing sent again.`,
      );
      await this.saveRefunded(id, remote.amount_refunded, actorId, ip, {
        alreadyRefundedAtRazorpay: true,
        reason,
      });
      return;
    }
    const refund = await this.razorpay.refund(payment.razorpayPaymentId!, value, {
      reason: reason.slice(0, 250),
    });
    await this.saveRefunded(id, remote.amount_refunded + refund.amount, actorId, ip, {
      refund: refund.amount,
      razorpayRefundId: refund.id,
      reason,
    });
  }

  /**
   * Saves Razorpay's refunded total on a payment and logs it. The row is locked
   * and the total never goes down, because the refund webhook may have saved it first.
   */
  private async saveRefunded(
    id: string,
    refunded: number,
    actorId: string,
    ip: string | null,
    details: Record<string, string | number | boolean>,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM payments WHERE id = ${id}::uuid FOR UPDATE`;
      const before = await tx.payment.findUniqueOrThrow({
        where: { id },
        select: { amount: true, refundedAmount: true, status: true },
      });
      const total = Math.min(before.amount, Math.max(before.refundedAmount, refunded));
      await tx.payment.update({
        where: { id },
        data: {
          refundedAmount: total,
          status: total >= before.amount ? 'refunded' : 'partially_refunded',
          refundedAt: new Date(),
        },
      });
      await logActivity(tx, {
        actorId,
        action: 'payment.refund',
        targetType: 'payment',
        targetId: id,
        before: { refundedAmount: before.refundedAmount, status: before.status },
        after: { refundedAmount: total, ...details },
        ip,
      });
    });
  }

  /** What can still be refunded: the whole rest by default, never more. */
  private async refundable(id: string, amount: number | undefined): Promise<number> {
    const payment = await this.prisma.payment.findUnique({
      where: { id },
      select: { status: true, amount: true, refundedAmount: true, razorpayPaymentId: true },
    });
    if (!payment) throw notFound('Payment');
    const left = payment.amount - payment.refundedAmount;
    const value = amount ?? left;
    if (
      (payment.status !== 'paid' && payment.status !== 'partially_refunded') ||
      !payment.razorpayPaymentId ||
      value <= 0 ||
      value > left
    ) {
      throw new AppError(
        ErrorCode.REFUND_INVALID,
        `Only a paid payment can be refunded, up to ₹${(left / 100).toFixed(2)}.`,
        HttpStatus.CONFLICT,
        { refundable: Math.max(left, 0) },
      );
    }
    return value;
  }

  private async loadSubscription(id: string) {
    const sub = await this.prisma.subscription.findUnique({ where: { id } });
    if (!sub) throw notFound('Subscription');
    return sub;
  }
}

function pick(row: object, keys: string[]): Prisma.InputJsonObject {
  const source = row as Record<string, unknown>;
  return Object.fromEntries(keys.map((k) => [k, source[k] as Prisma.InputJsonValue]));
}
