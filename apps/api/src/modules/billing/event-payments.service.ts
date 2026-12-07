import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  type EventCheckout,
  type EventPricing,
  formatRupees,
  gstIncluded,
  type MyEvent,
  type verifyEventPaymentSchema,
  withGst,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import { AlertService } from '../../infra/alerts/alerts.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { eventState } from '../places/places.service';
import { LocalEventsService } from '../local-events/local-events.service';
import { NotifierService } from '../notifications/notifier.service';
import { InvoiceService } from './invoice.service';
import { paymentsUnavailable, RazorpayClient, type RazorpayPayment } from './razorpay.client';
import { SubscriptionEventsService } from './subscription-events.service';

type Verify = z.output<typeof verifyEventPaymentSchema>;

/** An unpaid order is reused for this long, so retrying Checkout doesn't pile up orders. */
const REUSE_ORDER_MS = 30 * 60_000;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Event not found.', HttpStatus.NOT_FOUND);
const invalid = () =>
  new AppError(
    ErrorCode.PAYMENT_INVALID,
    "We couldn't confirm this payment. If money was taken, your event goes live within a few minutes, or the money comes back.",
    HttpStatus.BAD_REQUEST,
  );

/**
 * Paying for an event post (U-31, rule 11). The server sets the amount (the
 * admin's event price + GST) and creates a Razorpay one-time order; Checkout
 * pays it; the signature is checked and the payment read back from Razorpay,
 * never trusting the browser. The `payment.captured` / `order.paid` webhook
 * does the same if the browser never comes back. Settling locks the payment
 * row, so it happens once: the payment is marked paid with its GST invoice,
 * and the event goes live if it still can (a draft, not ended, poster's
 * account active and allowed to post). If it can't, the money is refunded
 * automatically.
 */
@Injectable()
export class EventPaymentsService {
  private readonly logger = new Logger(EventPaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly settings: SettingsService,
    private readonly invoices: InvoiceService,
    private readonly subscriptionEvents: SubscriptionEventsService,
    private readonly events: LocalEventsService,
    private readonly notifier: NotifierService,
    private readonly alerts: AlertService,
  ) {}

  async pricing(): Promise<EventPricing> {
    const s = await this.settings.get();
    return {
      available: this.razorpay.enabled && s.eventPrice > 0,
      price: s.eventPrice,
      priceWithGst: withGst(s.eventPrice),
      maxDays: s.eventMaxDays,
    };
  }

  async checkout(userId: string, eventId: string, now = new Date()): Promise<EventCheckout> {
    if (!this.razorpay.enabled) {
      throw paymentsUnavailable("Online payment isn't available yet, so events can't be posted.");
    }
    const event = await this.prisma.localEvent.findFirst({
      where: { id: eventId, userId },
      select: { id: true, title: true, status: true, endsAt: true },
    });
    if (!event) throw notFound();
    if (event.status !== 'draft') {
      throw new AppError(
        ErrorCode.EVENT_STATE_INVALID,
        'This event is already paid for.',
        HttpStatus.CONFLICT,
        { state: event.status },
      );
    }
    // The poster may have been blocked since, and the event must still fit the
    // admin's limits now (it may have been saved days ago).
    await this.events.assertMayPost(userId);
    await this.events.assertDates(event.endsAt, now);
    const { eventPrice } = await this.settings.get();
    if (eventPrice <= 0) throw paymentsUnavailable("Posting events isn't open yet.");
    const amount = withGst(eventPrice);
    const description = `Event post: ${event.title}`;

    const open = await this.prisma.payment.findFirst({
      where: {
        eventId,
        userId,
        purpose: 'event',
        status: 'created',
        amount,
        razorpayOrderId: { not: null },
        createdAt: { gt: new Date(now.getTime() - REUSE_ORDER_MS) },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, razorpayOrderId: true },
    });
    if (open?.razorpayOrderId) {
      return this.ticket(open.id, open.razorpayOrderId, amount, description);
    }

    const payment = await this.prisma.payment.create({
      data: {
        userId,
        eventId,
        purpose: 'event',
        amount,
        gstAmount: gstIncluded(amount),
        status: 'created',
      },
      select: { id: true },
    });
    try {
      const order = await this.razorpay.createOrder({
        amount,
        receipt: payment.id,
        notes: { kind: 'event', paymentId: payment.id, eventId, userId },
      });
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { razorpayOrderId: order.id },
      });
      return this.ticket(payment.id, order.id, amount, description);
    } catch (error) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'failed', failureReason: 'The payment order could not be created.' },
      });
      throw error;
    }
  }

  /** Checkout finished in the browser (U-31). */
  async verify(userId: string, eventId: string, input: Verify): Promise<MyEvent> {
    if (!this.razorpay.enabled) throw paymentsUnavailable();
    if (
      !this.razorpay.verifyOrderCheckout(
        input.razorpayOrderId,
        input.razorpayPaymentId,
        input.razorpaySignature,
      )
    ) {
      throw invalid();
    }
    const payment = await this.prisma.payment.findFirst({
      where: { razorpayOrderId: input.razorpayOrderId, userId, eventId, purpose: 'event' },
      select: { id: true },
    });
    if (!payment) throw notFound();
    const remote = await this.razorpay.fetchPayment(input.razorpayPaymentId);
    if (remote.order_id !== input.razorpayOrderId) throw invalid();
    // "authorized" is captured by Razorpay shortly; the webhook then settles it.
    if (remote.status === 'captured') await this.settle(payment.id, remote);
    return this.events.get(userId, eventId);
  }

  /** Webhook payment.captured / order.paid. False when it isn't an event order. */
  async onCaptured(remote: RazorpayPayment): Promise<boolean> {
    const payment = await this.byOrder(remote.order_id);
    if (!payment) return false;
    if (remote.status === 'captured') await this.settle(payment.id, remote);
    return true;
  }

  /** Webhook payment.failed. False when it isn't an event order. */
  async onFailed(remote: RazorpayPayment): Promise<boolean> {
    const payment = await this.byOrder(remote.order_id);
    if (!payment) return false;
    // Only a still-open payment: a retry on the same order may have succeeded already.
    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'created' },
      data: {
        status: 'failed',
        method: remote.method,
        failureReason: remote.error_description ?? 'Payment failed',
      },
    });
    return true;
  }

  /**
   * Marks the payment paid once and makes the event live if it still can;
   * otherwise refunds it. Safe to call again (verify and the webhook both do).
   */
  async settle(paymentId: string, remote: RazorpayPayment, now = new Date()): Promise<void> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      // Row lock: a parallel verify/webhook waits here, then sees it paid.
      const [row] = await tx.$queryRaw<
        { status: string; amount: number; event_id: string | null; user_id: string | null }[]
      >`SELECT status::text AS status, amount, event_id, user_id
        FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
      if (!row || (row.status !== 'created' && row.status !== 'failed')) return null;
      if (remote.amount !== row.amount) {
        throw new Error(
          `Event payment ${paymentId}: paid ${remote.amount}, expected ${row.amount}`,
        );
      }
      const event = row.event_id
        ? await tx.localEvent.findUnique({
            where: { id: row.event_id },
            select: {
              id: true,
              title: true,
              status: true,
              endsAt: true,
              user: { select: { status: true, canPostEvents: true } },
            },
          })
        : null;
      const paidAt = new Date(remote.created_at * 1000);
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'paid',
          razorpayPaymentId: remote.id,
          method: remote.method,
          paidAt,
          failureReason: null,
          placeOfSupply: event ? await eventState(tx, event.id) : null,
          buyerName: await posterName(tx, row.user_id),
          invoiceNumber: await this.invoices.nextNumber(tx, paidAt),
        },
      });
      let live = false;
      if (
        event &&
        event.status === 'draft' &&
        event.endsAt > now &&
        event.user.status === 'active' &&
        event.user.canPostEvents
      ) {
        const { count } = await tx.localEvent.updateMany({
          where: { id: event.id, status: 'draft' },
          data: { status: 'live', wentLiveAt: now },
        });
        live = count > 0;
      }
      return { live, title: event?.title ?? null, eventId: event?.id ?? null, userId: row.user_id };
    });
    if (!outcome) return;

    await this.invoices.email(paymentId);
    if (outcome.live && outcome.userId) {
      await this.notifier.notify([
        {
          userId: outcome.userId,
          type: 'event_update',
          title: 'Your event is live',
          body: `"${outcome.title}" now shows in the Events feed for people nearby.`,
          link: `/events/${outcome.eventId}`,
        },
      ]);
      return;
    }
    await this.refundUnposted(paymentId, remote, outcome);
  }

  /** The payment went through but the event couldn't go live: all the money goes back. */
  private async refundUnposted(
    paymentId: string,
    remote: RazorpayPayment,
    outcome: { title: string | null; userId: string | null },
  ): Promise<void> {
    try {
      await this.razorpay.refund(remote.id, remote.amount, {
        reason: 'event_not_posted',
        paymentId,
      });
      await this.subscriptionEvents.recordRefund(remote.id, remote.amount);
      if (outcome.userId) {
        await this.notifier.notify([
          {
            userId: outcome.userId,
            type: 'event_update',
            title: 'Payment refunded',
            body: `Your event${outcome.title ? ` "${outcome.title}"` : ''} couldn't go live, so ₹${formatRupees(remote.amount)} is on its way back to you.`,
            link: '/events/mine',
          },
        ]);
      }
    } catch (error) {
      // Never lost: the payment stays "paid" and the super admin refunds it from A-07.
      this.logger.error(`Refund of event payment ${paymentId} failed: ${String(error)}`);
      await this.alerts.send(
        `Event payment ${paymentId} (${remote.id}) needs a manual refund: the event could not go live and the automatic refund failed.`,
      );
    }
  }

  private byOrder(orderId: string | null | undefined) {
    if (!orderId) return Promise.resolve(null);
    return this.prisma.payment.findFirst({
      where: { razorpayOrderId: orderId, purpose: 'event' },
      select: { id: true },
    });
  }

  private ticket(
    paymentId: string,
    orderId: string,
    amount: number,
    description: string,
  ): EventCheckout {
    return {
      paymentId,
      razorpayOrderId: orderId,
      keyId: this.razorpay.keyId!,
      amount,
      currency: 'INR',
      description,
    };
  }
}

/** The poster's name as the invoice's buyer, frozen when the payment is paid. */
async function posterName(tx: Prisma.TransactionClient, userId: string | null): Promise<string> {
  const user = userId
    ? await tx.user.findUnique({ where: { id: userId }, select: { name: true } })
    : null;
  return user?.name || 'Adsapp customer';
}
