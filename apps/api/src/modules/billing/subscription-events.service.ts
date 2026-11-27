import { Injectable, Logger } from '@nestjs/common';
import { formatRupees, gstIncluded } from '@adsapp/shared';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { BillingSyncService } from './billing-sync.service';
import { InvoiceService } from './invoice.service';
import { RazorpayClient } from './razorpay.client';

type Tx = Prisma.TransactionClient;

export interface PaidCharge {
  razorpayPaymentId: string;
  /** Paise, incl. GST, as Razorpay charged it. */
  amount: number;
  method: string | null;
  paidAt: Date;
}

const DAY = 86_400_000;

/**
 * What happens to a subscription when Razorpay (webhook or checkout) or an
 * admin says so. Every method is idempotent: Razorpay retries webhooks and
 * checkout may confirm the same payment the webhook already did (rule 11).
 * Each ends with BillingSyncService.sync, which moves the shop's plan.
 */
@Injectable()
export class SubscriptionEventsService {
  private readonly logger = new Logger(SubscriptionEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly invoices: InvoiceService,
    private readonly sync: BillingSyncService,
    private readonly settings: SettingsService,
    private readonly notifier: NotifierService,
  ) {}

  /**
   * First payment or a monthly renewal: active, the paid period moves on,
   * the payment is recorded with its GST invoice (once per Razorpay payment
   * id). On a plan's first activation, the shop's other plan subscription
   * (the one it switched from) ends now.
   */
  async activate(
    subscriptionId: string,
    period: { start: Date | null; end: Date | null },
    charge: PaidCharge | null,
  ): Promise<void> {
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
        select: { id: true, shopId: true, kind: true, activatedAt: true },
      });
      await tx.subscription.update({
        where: { id: sub.id },
        data: {
          status: 'active',
          activatedAt: sub.activatedAt ?? now,
          graceUntil: null,
          ...(period.start && { currentPeriodStart: period.start }),
          ...(period.end && { currentPeriodEnd: period.end }),
        },
      });
      const paymentId = charge
        ? await this.recordPaid(tx, sub.id, sub.shopId, sub.kind, charge, period)
        : null;

      let replaced: { id: string; razorpaySubscriptionId: string | null }[] = [];
      if (sub.kind === 'plan' && !sub.activatedAt) {
        replaced = await tx.subscription.findMany({
          where: {
            shopId: sub.shopId,
            kind: 'plan',
            id: { not: sub.id },
            status: { in: ['active', 'past_due'] },
          },
          select: { id: true, razorpaySubscriptionId: true },
        });
        if (replaced.length > 0) {
          await tx.subscription.updateMany({
            where: { id: { in: replaced.map((r) => r.id) } },
            data: { status: 'cancelled', cancelledAt: now, currentPeriodEnd: now },
          });
        }
      }
      return { shopId: sub.shopId, paymentId, replaced };
    });

    for (const old of result.replaced) {
      if (!old.razorpaySubscriptionId) continue;
      await this.razorpay
        .cancelSubscription(old.razorpaySubscriptionId, false)
        .catch((error: unknown) =>
          this.logger.error(
            `Old subscription ${old.razorpaySubscriptionId} not cancelled: ${String(error)}`,
          ),
        );
    }
    await this.sync.sync(result.shopId);
    if (result.paymentId) await this.invoices.email(result.paymentId);
  }

  /**
   * A renewal payment failed (Razorpay retries, then halts). The shop keeps
   * its plan for the grace days after the paid month, then drops to Free.
   */
  async markPastDue(subscriptionId: string): Promise<void> {
    const { graceDays } = await this.settings.get();
    const sub = await this.prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: {
        shopId: true,
        status: true,
        kind: true,
        currentPeriodEnd: true,
        graceUntil: true,
        shop: { select: { ownerId: true } },
      },
    });
    if (sub.status !== 'active' && sub.status !== 'past_due') return;
    const graceUntil =
      sub.graceUntil ?? new Date((sub.currentPeriodEnd ?? new Date()).getTime() + graceDays * DAY);
    await this.prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: 'past_due', graceUntil },
    });
    if (sub.status === 'active') {
      const what = sub.kind === 'plan' ? 'your plan' : 'the Delivery add-on';
      await this.notifier.notify([
        {
          userId: sub.shop.ownerId,
          type: 'system',
          shopId: sub.shopId,
          title: 'Payment failed',
          body: `We couldn't renew ${what}. Update your payment method in Razorpay before ${graceUntil.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })} to keep it.`,
          link: '/shop/billing',
        },
      ]);
    }
    await this.sync.sync(sub.shopId);
  }

  /** Razorpay ended the subscription (after a cancel, or cancelled from its dashboard). */
  async markCancelled(subscriptionId: string): Promise<void> {
    const sub = await this.prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: 'cancelled', cancelledAt: new Date() },
      select: { shopId: true },
    });
    await this.sync.sync(sub.shopId);
  }

  /** All cycles done, or the grace period ran out. */
  async markExpired(subscriptionId: string): Promise<void> {
    const sub = await this.prisma.subscription.update({
      where: { id: subscriptionId },
      data: { status: 'expired' },
      select: { shopId: true },
    });
    await this.sync.sync(sub.shopId);
  }

  /** A failed charge, for the payments view (A-07). A paid record is never overwritten. */
  async recordFailed(
    subscriptionId: string,
    charge: {
      razorpayPaymentId: string;
      amount: number;
      method: string | null;
      reason: string | null;
    },
  ): Promise<void> {
    const sub = await this.prisma.subscription.findUniqueOrThrow({
      where: { id: subscriptionId },
      select: { shopId: true, kind: true },
    });
    const existing = await this.prisma.payment.findUnique({
      where: { razorpayPaymentId: charge.razorpayPaymentId },
      select: { status: true },
    });
    if (existing && existing.status !== 'created' && existing.status !== 'failed') return;
    await this.prisma.payment.upsert({
      where: { razorpayPaymentId: charge.razorpayPaymentId },
      update: { status: 'failed', failureReason: charge.reason },
      create: {
        shopId: sub.shopId,
        subscriptionId,
        purpose: sub.kind === 'plan' ? 'subscription' : 'delivery_addon',
        amount: charge.amount,
        gstAmount: gstIncluded(charge.amount),
        method: charge.method,
        status: 'failed',
        razorpayPaymentId: charge.razorpayPaymentId,
        failureReason: charge.reason,
      },
    });
  }

  /**
   * Razorpay processed a refund: `refunded` is the payment's total refunded so far.
   * Only ever raises the saved total, in one conditional update: a late webhook
   * carrying an older total can't overwrite a newer one.
   */
  async recordRefund(razorpayPaymentId: string, refunded: number): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { razorpayPaymentId },
      select: { id: true, amount: true, refundedAmount: true },
    });
    if (!payment || refunded <= payment.refundedAmount) return;
    const { count } = await this.prisma.payment.updateMany({
      where: { id: payment.id, refundedAmount: { lt: refunded } },
      data: {
        refundedAmount: refunded,
        status: refunded >= payment.amount ? 'refunded' : 'partially_refunded',
        refundedAt: new Date(),
      },
    });
    if (count === 0) return;
    this.logger.log(`Payment ${razorpayPaymentId}: ₹${formatRupees(refunded)} refunded in total`);
  }

  /** Records a paid charge once, with the next invoice number. Returns its id, or null if known. */
  private async recordPaid(
    tx: Tx,
    subscriptionId: string,
    shopId: string,
    kind: 'plan' | 'delivery_addon',
    charge: PaidCharge,
    period: { start: Date | null; end: Date | null },
  ): Promise<string | null> {
    const existing = await tx.payment.findUnique({
      where: { razorpayPaymentId: charge.razorpayPaymentId },
      select: { id: true, status: true },
    });
    if (existing && existing.status !== 'created' && existing.status !== 'failed') return null;
    const fields = {
      status: 'paid' as const,
      amount: charge.amount,
      gstAmount: gstIncluded(charge.amount),
      method: charge.method,
      paidAt: charge.paidAt,
      periodStart: period.start,
      periodEnd: period.end,
      failureReason: null,
      invoiceNumber: await this.invoices.nextNumber(tx, charge.paidAt),
    };
    const payment = existing
      ? await tx.payment.update({ where: { id: existing.id }, data: fields, select: { id: true } })
      : await tx.payment.create({
          data: {
            ...fields,
            shopId,
            subscriptionId,
            purpose: kind === 'plan' ? 'subscription' : 'delivery_addon',
            razorpayPaymentId: charge.razorpayPaymentId,
          },
          select: { id: true },
        });
    return payment.id;
  }
}
