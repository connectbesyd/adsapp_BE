import { createHash } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { fromUnix } from './billing-rules';
import { EventPaymentsService } from './event-payments.service';
import { RazorpayClient, type RazorpayPayment, type RazorpaySubscription } from './razorpay.client';
import { SubscriptionEventsService } from './subscription-events.service';
import { WhatsappRechargeService } from '../whatsapp/whatsapp-recharge.service';

interface WebhookBody {
  event: string;
  payload: {
    subscription?: { entity: RazorpaySubscription };
    payment?: { entity: RazorpayPayment };
    refund?: { entity: { id: string; payment_id: string; amount: number } };
  };
}

/**
 * Razorpay webhooks (rule 11, PRD §12 rule 8): every request is checked
 * against X-Razorpay-Signature, stored by its event id and processed once —
 * a repeat of a processed event does nothing. If processing fails the error
 * is stored and the request answers 500, so Razorpay sends it again.
 *
 * Handled: subscription.activated / charged (paid month), pending / halted
 * (renewal failed: grace period), cancelled, completed, payment.failed and
 * refund.processed; for event posts (one-time orders) payment.captured /
 * order.paid (the event goes live) and payment.failed. Amounts always come
 * from Razorpay, never the browser.
 */
@Injectable()
export class RazorpayWebhookService {
  private readonly logger = new Logger(RazorpayWebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly events: SubscriptionEventsService,
    private readonly eventPayments: EventPaymentsService,
    private readonly whatsappRecharges: WhatsappRechargeService,
  ) {}

  async handle(
    rawBody: Buffer | undefined,
    signature: string | undefined,
    eventId: string | undefined,
  ) {
    if (!rawBody || !this.razorpay.verifyWebhook(rawBody, signature)) {
      throw new AppError(
        ErrorCode.PAYMENT_INVALID,
        'Bad webhook signature.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const body = JSON.parse(rawBody.toString('utf8')) as WebhookBody;
    // Razorpay sends the event id in a header; fall back to a hash of the body.
    const id = eventId ?? `sha256:${createHash('sha256').update(rawBody).digest('hex')}`;

    const existing = await this.prisma.webhookEvent.findUnique({
      where: { id },
      select: { processedAt: true },
    });
    if (existing?.processedAt) return { duplicate: true };
    if (!existing) {
      await this.prisma.webhookEvent
        .create({
          data: { id, event: body.event, payload: body as unknown as Prisma.InputJsonValue },
        })
        .catch(() => undefined); // a parallel delivery stored it first
    }

    try {
      await this.process(body);
      await this.prisma.webhookEvent.update({
        where: { id },
        data: { processedAt: new Date(), error: null },
      });
      return { duplicate: false };
    } catch (error) {
      this.logger.error(`Webhook ${body.event} (${id}) failed: ${String(error)}`);
      await this.prisma.webhookEvent.update({
        where: { id },
        data: { error: String(error).slice(0, 1000) },
      });
      throw error;
    }
  }

  private async process(body: WebhookBody): Promise<void> {
    const remote = body.payload.subscription?.entity;
    const payment = body.payload.payment?.entity;

    if (body.event === 'refund.processed' || body.event === 'refund.created') {
      if (payment) await this.events.recordRefund(payment.id, payment.amount_refunded);
      return;
    }
    // Event posts are one-time orders, not subscriptions (U-31).
    // WhatsApp credit packs are one-time orders too (S-25).
    if ((body.event === 'payment.captured' || body.event === 'order.paid') && payment) {
      if (await this.eventPayments.onCaptured(payment)) return;
      if (await this.whatsappRecharges.onCaptured(payment)) return;
    }
    if (
      body.event === 'payment.failed' &&
      payment &&
      ((await this.eventPayments.onFailed(payment)) ||
        (await this.whatsappRecharges.onFailed(payment)))
    ) {
      return;
    }
    if (body.event === 'payment.failed') {
      const subId = payment && (payment.subscription_id ?? noteOf(payment.notes, 'subscriptionId'));
      const sub = subId ? await this.find(subId) : null;
      if (payment && sub) {
        await this.events.recordFailed(sub.id, {
          razorpayPaymentId: payment.id,
          amount: payment.amount,
          method: payment.method,
          reason: payment.error_description ?? null,
        });
      }
      return;
    }
    if (!remote) {
      this.logger.debug(`Webhook ${body.event} ignored`);
      return;
    }

    const sub = await this.find(remote.id);
    if (!sub) {
      this.logger.warn(`Webhook ${body.event} for unknown subscription ${remote.id}`);
      return;
    }
    const period = { start: fromUnix(remote.current_start), end: fromUnix(remote.current_end) };
    switch (body.event) {
      case 'subscription.activated':
      case 'subscription.charged':
      case 'subscription.resumed':
        await this.events.activate(
          sub.id,
          period,
          payment && payment.status === 'captured'
            ? {
                razorpayPaymentId: payment.id,
                amount: payment.amount,
                method: payment.method,
                paidAt: new Date(payment.created_at * 1000),
              }
            : null,
        );
        return;
      case 'subscription.pending':
      case 'subscription.halted':
        await this.events.markPastDue(sub.id);
        return;
      case 'subscription.cancelled':
        await this.events.markCancelled(sub.id);
        return;
      case 'subscription.completed':
        await this.events.markExpired(sub.id);
        return;
      case 'subscription.authenticated':
        // Set up for a later start (a downgrade or a resume, B3): scheduled.
        // Also sent for immediate ones; markScheduled ignores those.
        await this.events.markScheduled(sub.id, fromUnix(remote.start_at));
        return;
      default:
        // paused, updated…: nothing to do.
        this.logger.debug(`Webhook ${body.event} ignored`);
    }
  }

  /** By Razorpay's id ("sub_…"), or by our own id taken from the payment's notes. */
  private async find(id: string): Promise<{ id: string } | null> {
    if (id.startsWith('sub_')) {
      return this.prisma.subscription.findUnique({
        where: { razorpaySubscriptionId: id },
        select: { id: true },
      });
    }
    if (!isUuid(id)) return null;
    return this.prisma.subscription.findUnique({ where: { id }, select: { id: true } });
  }
}

function noteOf(notes: RazorpayPayment['notes'], key: string): string | null {
  if (!notes || Array.isArray(notes)) return null;
  const value = (notes as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
