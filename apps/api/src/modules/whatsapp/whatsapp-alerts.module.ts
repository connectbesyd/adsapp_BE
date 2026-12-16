import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import { NotifierModule } from '../notifications/notifier.module';
import { WhatsappAlertsService } from './whatsapp-alerts.service';

/** Queuing and settling WhatsApp order alerts (S-25); used by orders, the webhook and the worker. */
@Module({
  imports: [NotifierModule, BullModule.registerQueue({ name: QueueName.WHATSAPP })],
  providers: [WhatsappAlertsService],
  exports: [WhatsappAlertsService],
})
export class WhatsappAlertsModule {}
