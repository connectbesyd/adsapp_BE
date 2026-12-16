import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { WhatsappApiError, WhatsappClient } from '../../../infra/whatsapp/whatsapp.client';
import { orderAlertBody } from '../order-alert';
import { WhatsappAlertsService } from '../whatsapp-alerts.service';

export type SendResult = { sent: string } | { skipped: string } | { failed: string };

/**
 * Worker side of an order alert (S-25): sends a queued message once. The
 * text is built from the order now (never stored). A refused send, or the
 * last try of a failing one, marks the message failed and gives the credit
 * back; other errors are thrown so BullMQ retries with backoff.
 */
@Injectable()
export class WhatsappSendService {
  private readonly logger = new Logger(WhatsappSendService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: WhatsappClient,
    private readonly alerts: WhatsappAlertsService,
  ) {}

  async run(messageId: string, finalAttempt: boolean): Promise<SendResult> {
    const message = await this.prisma.whatsappMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        status: true,
        toNumber: true,
        order: {
          select: {
            id: true,
            number: true,
            total: true,
            deliveryFee: true,
            note: true,
            addressSnapshot: true,
            shop: { select: { name: true } },
            items: {
              select: { name: true, variantLabel: true, quantity: true, lineTotal: true },
              orderBy: { name: 'asc' },
            },
          },
        },
      },
    });
    if (!message || message.status !== 'queued') {
      return { skipped: message ? `already ${message.status}` : 'not found' };
    }
    if (!message.order) {
      await this.alerts.markFailed({ id: messageId }, 'The order no longer exists');
      return { failed: 'order gone' };
    }

    try {
      const { id } = await this.client.sendOrderAlert(
        message.toNumber,
        orderAlertBody(message.order),
        message.order.id,
      );
      await this.prisma.whatsappMessage.updateMany({
        where: { id: messageId, status: 'queued' },
        data: { status: 'sent', providerMessageId: id, sentAt: new Date(), error: null },
      });
      return { sent: id };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const permanent = error instanceof WhatsappApiError && error.permanent;
      if (!permanent && !finalAttempt) {
        this.logger.warn(`WhatsApp message ${messageId}: ${reason}; will retry`);
        throw error;
      }
      this.logger.warn(`WhatsApp message ${messageId} failed: ${reason}`);
      await this.alerts.markFailed({ id: messageId }, reason);
      return { failed: reason };
    }
  }
}
