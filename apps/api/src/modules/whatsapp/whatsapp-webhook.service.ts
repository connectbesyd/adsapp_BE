import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { WhatsappClient } from '../../infra/whatsapp/whatsapp.client';
import { WhatsappAlertsService } from './whatsapp-alerts.service';

interface StatusUpdate {
  id: string;
  status: string;
  timestamp?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
}

interface WebhookBody {
  object?: string;
  entry?: { changes?: { field?: string; value?: { statuses?: StatusUpdate[] } }[] }[];
}

/**
 * Meta's WhatsApp webhook (S-25). Meta checks the URL once with a GET
 * (hub.verify_token must match WHATSAPP_WEBHOOK_VERIFY_TOKEN), then POSTs
 * delivery updates signed with the app secret (X-Hub-Signature-256 over the
 * raw body). Updates only move a message forward, and `failed` settles once
 * (credit back), so Meta's retries and repeats are harmless. Replies people
 * send to the business number are ignored.
 */
@Injectable()
export class WhatsappWebhookService {
  private readonly logger = new Logger(WhatsappWebhookService.name);

  constructor(
    private readonly client: WhatsappClient,
    private readonly alerts: WhatsappAlertsService,
  ) {}

  /** The GET handshake: returns hub.challenge when the token matches. */
  challenge(mode: string | undefined, token: string | undefined, challenge: string | undefined) {
    if (
      mode === 'subscribe' &&
      this.client.verifyToken &&
      token === this.client.verifyToken &&
      challenge
    ) {
      return challenge;
    }
    throw new AppError(ErrorCode.FORBIDDEN, 'Webhook verification failed.', HttpStatus.FORBIDDEN);
  }

  async handle(rawBody: Buffer | undefined, signature: string | undefined): Promise<void> {
    if (!rawBody || !this.client.verifyWebhook(rawBody, signature)) {
      throw new AppError(ErrorCode.FORBIDDEN, 'Bad webhook signature.', HttpStatus.FORBIDDEN);
    }
    const body = JSON.parse(rawBody.toString('utf8')) as WebhookBody;
    if (body.object !== 'whatsapp_business_account') return;
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        if (change.field !== 'messages') continue;
        for (const update of change.value?.statuses ?? []) await this.apply(update);
      }
    }
  }

  private async apply(update: StatusUpdate): Promise<void> {
    if (!update.id) return;
    const at = update.timestamp ? new Date(Number(update.timestamp) * 1000) : new Date();
    switch (update.status) {
      case 'sent':
      case 'delivered':
      case 'read':
        await this.alerts.markStatus(update.id, update.status, at);
        return;
      case 'failed': {
        const e = update.errors?.[0];
        const reason = e?.error_data?.details ?? e?.message ?? e?.title ?? 'Not delivered';
        await this.alerts.markFailed(
          { providerMessageId: update.id },
          `WhatsApp: ${reason}${e?.code ? ` (${e.code})` : ''}`,
        );
        return;
      }
      default:
        this.logger.debug(`WhatsApp status ${update.status} ignored`);
    }
  }
}
