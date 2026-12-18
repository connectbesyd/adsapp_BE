import { Injectable, Logger } from '@nestjs/common';
import { formatRupees, gstIncluded } from '@adsapp/shared';
import { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { BillingSyncService } from './billing-sync.service';
import { InvoiceService } from './invoice.service';
import { LatePaymentService } from './late-payment.service';
import { RemoteCancelService } from './remote-cancel.service';

type Tx = Prisma.TransactionClient;

export interface PaidCharge {
  razorpayPaymentId: string;
  /** Paise, incl. GST, as Razorpay charged it. */
  amount: number;
  method: string | null;
  paidAt: Date;
}

const DAY = 86_400_000;
/** A start closer than this is "now", not a scheduled package. */
const SCHEDULE_MIN_MS = 5 * 60_000;

/** Plan rows a newly paid or scheduled package replaces. */
const scheduledWhere = { status: 'pending', startsAt: { not: null } } as const;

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
    private readonly remoteCancel: RemoteCancelService,
    private readonly latePayments: LatePaymentService,
    private readonly invoices: InvoiceService,
    private readonly sync: BillingSyncService,
    private readonly settings: SettingsService,
    private readonly notifier: NotifierService,
  ) {}

  /**
   * First payment or a monthly renewal: active, the paid period moves on,
   * the payment is recorded with its GST invoice (once per Razorpay payment
   * id). On a plan's first activation, the shop's other plan subscriptions
   * end now: the one it switched from and any package scheduled for later.
   *
   * A subscription that already ended here (cancelled or expired) is never
   * switched back on (audit B1): its payment is recorded without an invoice
   * and LatePaymentService refunds it and cancels it at Razorpay.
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
        select: {
          id: true,
          shopId: true,
          activatedAt: true,
          status: true,
          razorpaySubscriptionId: true,
        },
      });
      if (sub.status === 'cancelled' || sub.status === 'expired') {
        // A retried webhook for a charge that was already recorded with its GST
        // invoice while the subscription was live (then replaced by an upgrade):
        // a real, invoiced payment. Only cancel at Razorpay, never refund (H1).
        const invoiced = charge
          ? await tx.payment.findUnique({
              where: { razorpayPaymentId: charge.razorpayPaymentId },
              select: { invoiceNumber: true },
            })
          : null;
        if (invoiced?.invoiceNumber) {
          return { late: sub, firstTime: false, keepPayment: true } as const;
        }
        const recorded = charge
          ? await this.recordPaid(tx, sub.id, sub.shopId, charge, period, false)
          : null;
        return { late: sub, firstTime: !charge || recorded !== null, keepPayment: false } as const;
      }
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
        ? await this.recordPaid(tx, sub.id, sub.shopId, charge, period)
        : null;

      let replaced: { id: string; razorpaySubscriptionId: string | null }[] = [];
      if (!sub.activatedAt) {
        replaced = await tx.subscription.findMany({
          where: {
            shopId: sub.shopId,
            kind: 'plan',
            id: { not: sub.id },
            OR: [{ status: { in: ['active', 'past_due'] } }, scheduledWhere],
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
      return { late: null, shopId: sub.shopId, paymentId, replaced };
    });

    if (result.late) {
      await this.latePayments.reject(
        result.late,
        result.keepPayment ? null : charge,
        result.firstTime,
      );
      return;
    }
    for (const old of result.replaced) {
      // Never throws: a failed cancel is retried by the worker (B2).
      if (old.razorpaySubscriptionId)
        await this.remoteCancel.cancel(old.razorpaySubscriptionId, false);
    }
    await this.sync.sync(result.shopId);
    if (result.paymentId) await this.invoices.email(result.paymentId);
  }

  /**
   * A checkout for a package that starts later was authorised at Razorpay
   * (a downgrade from the end of the paid month, or a resume; audit B3/B4).
   * The row stays pending with `startsAt`, until Razorpay's first charge
   * activates it. Only now that the owner has finished the checkout, the
   * shop's renewing plan is set to end at the end of its paid month (so an
   * abandoned checkout changes nothing), and an earlier scheduled package is
   * replaced. Safe to repeat. A start within a few minutes is not a schedule:
   * that subscription activates on its first charge.
   */
  async markScheduled(subscriptionId: string, startsAt: Date | null): Promise<void> {
    const now = new Date();
    if (!startsAt || startsAt.getTime() < now.getTime() + SCHEDULE_MIN_MS) return;
    const result = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
        select: { id: true, shopId: true, status: true, razorpaySubscriptionId: true },
      });
      if (sub.status === 'cancelled' || sub.status === 'expired') return { late: sub } as const;
      if (sub.status !== 'pending') return null;
      await tx.subscription.update({ where: { id: sub.id }, data: { startsAt } });
      const others = await tx.subscription.findMany({
        where: {
          shopId: sub.shopId,
          kind: 'plan',
          id: { not: sub.id },
          OR: [
            { status: { in: ['active', 'past_due'] }, cancelAtPeriodEnd: false },
            scheduledWhere,
          ],
        },
        select: { id: true, status: true, razorpaySubscriptionId: true },
      });
      const toEnd = others.filter((o) => o.status !== 'pending');
      const replaced = others.filter((o) => o.status === 'pending');
      if (toEnd.length > 0) {
        await tx.subscription.updateMany({
          where: { id: { in: toEnd.map((o) => o.id) } },
          data: { cancelAtPeriodEnd: true },
        });
      }
      if (replaced.length > 0) {
        await tx.subscription.updateMany({
          where: { id: { in: replaced.map((o) => o.id) } },
          data: { status: 'cancelled', cancelledAt: now },
        });
      }
      return { late: null, shopId: sub.shopId, toEnd, replaced };
    });
    if (!result) return;
    if (result.late) {
      // Authorised after it was dropped as unfinished: stop it before its first charge.
      if (result.late.razorpaySubscriptionId) {
        await this.remoteCancel.cancel(result.late.razorpaySubscriptionId, false);
      }
      return;
    }
    for (const o of result.toEnd) {
      if (o.razorpaySubscriptionId) await this.remoteCancel.cancel(o.razorpaySubscriptionId, true);
    }
    for (const o of result.replaced) {
      if (o.razorpaySubscriptionId) await this.remoteCancel.cancel(o.razorpaySubscriptionId, false);
    }
    await this.sync.sync(result.shopId);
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
      await this.notifier.notify([
        {
          userId: sub.shop.ownerId,
          type: 'system',
          shopId: sub.shopId,
          title: 'Payment failed',
          body: `We couldn't renew your package. Update your payment method in Razorpay before ${graceUntil.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })} to keep it.`,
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
      // Razorpay confirms the cancel: nothing left to retry (B2).
      data: { status: 'cancelled', cancelledAt: new Date(), remoteCancelPending: false },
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
      select: { shopId: true },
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
        purpose: 'subscription',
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
    charge: PaidCharge,
    period: { start: Date | null; end: Date | null },
    /** false for a late payment that is refunded (B1): no GST invoice. */
    withInvoice = true,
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
      invoiceNumber: withInvoice ? await this.invoices.nextNumber(tx, charge.paidAt) : null,
      ...(withInvoice ? await this.invoices.buyer(tx, shopId) : {}),
    };
    const payment = existing
      ? await tx.payment.update({ where: { id: existing.id }, data: fields, select: { id: true } })
      : await tx.payment.create({
          data: {
            ...fields,
            shopId,
            subscriptionId,
            purpose: 'subscription',
            razorpayPaymentId: charge.razorpayPaymentId,
          },
          select: { id: true },
        });
    return payment.id;
  }
}
