import { Module } from '@nestjs/common';
import { WhatsappAlertsModule } from '../whatsapp-alerts.module';
import { WhatsappJobsProcessor } from './whatsapp-jobs.processor';
import { WhatsappSendService } from './whatsapp-send.service';

/** Sends WhatsApp order alerts; imported only by WorkerModule. */
@Module({
  imports: [WhatsappAlertsModule],
  providers: [WhatsappSendService, WhatsappJobsProcessor],
})
export class WhatsappWorkerModule {}
