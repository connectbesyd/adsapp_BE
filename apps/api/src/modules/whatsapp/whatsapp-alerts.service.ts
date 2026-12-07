import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { QueueName, WHATSAPP } from '@adsapp/shared';
import type { Queue } from 'bullmq';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { WhatsappClient } from '../../infra/whatsapp/whatsapp.client';
import { NotifierService } from '../notifications/notifier.service';
import { refundCredit, takeCredit } from './whatsapp-credits';
import { SEND_ATTEMPTS, WhatsappJob, type WhatsappSendJobData } from './whatsapp-jobs';

/**
 * WhatsApp order alerts to shops (S-25). When an order is placed and the
 * shop has alerts on with a verified number, one credit is taken and a
 * `whatsapp.send` job queued (the worker builds the text from the order and
 * sends it). With no credits the message is recorded as skipped: the order
 * itself is never held up, and push and the dashboard work as always. A
 * message WhatsApp can't deliver is marked failed once and its credit
 * comes back.
 */
@Injectable()
export class WhatsappAlertsService {
  private readonly logger = new Logger(WhatsappAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: WhatsappClient,
    private readonly notifier: NotifierService,
    @InjectQueue(QueueName.WHATSAPP) private readonly queue: Queue<WhatsappSendJobData>,
  ) {}

  /** Call after the order committed. Never throws. One alert per order. */
  async orderPlaced(orderId: string, now = new Date()): Promise<void> {
    if (!this.client.available) return;
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const order = await tx.order.findUnique({
          where: { id: orderId },
          select: {
            shopId: true,
            shop: {
              select: {
                ownerId: true,
                whatsappAlerts: {
                  select: { enabled: true, alertNumber: true, verifiedAt: true },
                },
              },
            },
          },
        });
        const settings = order?.shop.whatsappAlerts;
        if (!order || !settings?.enabled || !settings.alertNumber || !settings.verifiedAt) {
          return null;
        }
        const existing = await tx.whatsappMessage.findUnique({
          where: { orderId_kind: { orderId, kind: 'order_alert' } },
          select: { id: true },
        });
        if (existing) return null;
        const message = await tx.whatsappMessage.create({
          data: {
            shopId: order.shopId,
            orderId,
            kind: 'order_alert',
            toNumber: settings.alertNumber,
          },
          select: { id: true },
        });
        const credit = await takeCredit(tx, order.shopId, { orderId, messageId: message.id }, now);
        await tx.whatsappMessage.update({
          where: { id: message.id },
          data: credit
            ? { creditSource: credit.source, creditMonth: credit.month }
            : { status: 'skipped', error: 'No credits left' },
        });
        return { messageId: message.id, credit, shopId: order.shopId, ownerId: order.shop.ownerId };
      });
      if (!outcome?.credit) return;

      await this.queue.add(
        WhatsappJob.SEND,
        { messageId: outcome.messageId },
        {
          jobId: outcome.messageId,
          attempts: SEND_ATTEMPTS,
          backoff: { type: 'exponential', delay: 10_000 },
        },
      );
      const left = outcome.credit.left;
      if (left === WHATSAPP.LOW_BALANCE || left === 0) {
        await this.notifier.notify([
          {
            userId: outcome.ownerId,
            type: 'system',
            shopId: outcome.shopId,
            title: left === 0 ? 'WhatsApp credits used up' : 'WhatsApp credits running low',
            body:
              left === 0
                ? 'That was your last WhatsApp order alert. Recharge to keep getting new orders on WhatsApp.'
                : `${left} WhatsApp order alerts left. Recharge so you don't miss an order.`,
            link: '/shop/whatsapp',
          },
        ]);
      }
    } catch (error) {
      this.logger.warn(`WhatsApp alert for order ${orderId} not queued: ${String(error)}`);
    }
  }

  /**
   * A message WhatsApp couldn't deliver (send refused, retries used up, or a
   * `failed` status from the webhook): marked failed once, the credit comes
   * back and the owner is told. Delivered or read messages never turn failed.
   */
  async markFailed(
    where: { id: string } | { providerMessageId: string },
    error: string,
    now = new Date(),
  ): Promise<void> {
    const result = await this.prisma.$transaction(async (tx) => {
      const message = await tx.whatsappMessage.findUnique({
        where,
        select: {
          id: true,
          shopId: true,
          orderId: true,
          creditSource: true,
          creditMonth: true,
          toNumber: true,
          order: { select: { number: true } },
          shop: { select: { ownerId: true } },
        },
      });
      if (!message) return null;
      const { count } = await tx.whatsappMessage.updateMany({
        where: { id: message.id, status: { in: ['queued', 'sent'] } },
        data: { status: 'failed', error: error.slice(0, 500), failedAt: now },
      });
      if (count === 0) return null;
      const refunded = await refundCredit(tx, message, now);
      return { message, refunded };
    });
    if (!result) return;
    const { message, refunded } = result;
    const order = message.order ? `order #${message.order.number}` : 'an order';
    await this.notifier.notify([
      {
        userId: message.shop.ownerId,
        type: 'system',
        shopId: message.shopId,
        orderId: message.orderId,
        title: 'WhatsApp alert not delivered',
        body: `The WhatsApp message for ${order} didn't reach ${message.toNumber}${
          refunded ? ', so its credit is back' : ''
        }. Check the number uses WhatsApp.`,
        link: message.orderId ? `/shop/orders/${message.orderId}` : '/shop/whatsapp',
      },
    ]);
  }

  /**
   * Delivery updates from the webhook. Only ever moves forward
   * (sent → delivered → read); a late "delivered" after "read" changes nothing.
   */
  async markStatus(
    providerMessageId: string,
    status: 'sent' | 'delivered' | 'read',
    at: Date,
  ): Promise<void> {
    if (status === 'sent') {
      await this.prisma.whatsappMessage.updateMany({
        where: { providerMessageId, status: 'queued' },
        data: { status: 'sent', sentAt: at },
      });
      return;
    }
    if (status === 'delivered') {
      await this.prisma.whatsappMessage.updateMany({
        where: { providerMessageId, status: { in: ['queued', 'sent'] } },
        data: { status: 'delivered', deliveredAt: at },
      });
      return;
    }
    await this.prisma.whatsappMessage.updateMany({
      where: { providerMessageId, status: { in: ['queued', 'sent', 'delivered'] } },
      data: { status: 'read', readAt: at },
    });
  }
}
