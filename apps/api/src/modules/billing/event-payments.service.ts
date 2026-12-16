import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  type EventCheckout,
  type EventPricing,
  formatRupees,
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
import { OrderPaymentsService } from './order-payments.service';
import { paymentsUnavailable, RazorpayClient, type RazorpayPayment } from './razorpay.client';
import { SubscriptionEventsService } from './subscription-events.service';

type Verify = z.output<typeof verifyEventPaymentSchema>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Event not found.', HttpStatus.NOT_FOUND);
const invalid = () =>
  new AppError(
    ErrorCode.PAYMENT_INVALID,
    "We couldn't confirm this payment. If money was taken, your event goes live within a few minutes, or the money comes back.",
    HttpStatus.BAD_REQUEST,
  );

/**
 * Paying for an event post (U-31, rule 11) through a one-time Razorpay order
 * (`OrderPaymentsService`: the amount is the admin's event price + GST, read
 * now; signature checked, payment read back, settled once under a row lock,
 * by verify or the webhook). When paid, the event goes live if it still can
 * (a draft, not ended, poster's account active and allowed to post). If it
 * can't, the money is refunded automatically.
 */
@Injectable()
export class EventPaymentsService {
  private readonly logger = new Logger(EventPaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly orders: OrderPaymentsService,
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
    // Last, so a wrong event or a blocked poster gets its own answer first (TEST-14).
    if (!this.razorpay.enabled) {
      throw paymentsUnavailable("Online payment isn't available yet, so events can't be posted.");
    }
    return this.orders.open(
      'event',
      {
        amount: withGst(eventPrice),
        description: `Event post: ${event.title}`,
        fields: { userId, eventId },
        notes: { eventId, userId },
      },
      now,
    );
  }

  /** Checkout finished in the browser (U-31). */
  async verify(userId: string, eventId: string, input: Verify): Promise<MyEvent> {
    await this.orders.verify(
      'event',
      input,
      { userId, eventId },
      (id, remote) => this.settle(id, remote),
      { invalid, notFound },
    );
    return this.events.get(userId, eventId);
  }

  /** Webhook payment.captured / order.paid. False when it isn't an event order. */
  onCaptured(remote: RazorpayPayment): Promise<boolean> {
    return this.orders.onCaptured('event', remote, (id, r) => this.settle(id, r));
  }

  /** Webhook payment.failed. False when it isn't an event order. */
  onFailed(remote: RazorpayPayment): Promise<boolean> {
    return this.orders.onFailed('event', remote);
  }

  /**
   * Marks the payment paid once and makes the event live if it still can;
   * otherwise refunds it. Safe to call again (verify and the webhook both do).
   */
  async settle(paymentId: string, remote: RazorpayPayment, now = new Date()): Promise<void> {
    const outcome = await this.orders.settle(paymentId, remote, async (tx, row) => {
      const event = row.eventId
        ? await tx.localEvent.findUnique({
            where: { id: row.eventId },
            select: {
              id: true,
              title: true,
              status: true,
              endsAt: true,
              user: { select: { status: true, canPostEvents: true } },
            },
          })
        : null;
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
      return {
        buyer: {
          buyerName: await posterName(tx, row.userId),
          placeOfSupply: event ? await eventState(tx, event.id) : null,
        },
        result: {
          live,
          title: event?.title ?? null,
          eventId: event?.id ?? null,
          userId: row.userId,
        },
      };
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
}

/** The poster's name as the invoice's buyer, frozen when the payment is paid. */
async function posterName(tx: Prisma.TransactionClient, userId: string | null): Promise<string> {
  const user = userId
    ? await tx.user.findUnique({ where: { id: userId }, select: { name: true } })
    : null;
  return user?.name || 'Adsapp customer';
}
