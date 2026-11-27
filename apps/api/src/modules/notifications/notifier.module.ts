import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import { NotifierService } from './notifier.service';

/** Sending notifications; imported by the API modules and the worker alike. */
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.NOTIFICATIONS })],
  providers: [NotifierService],
  exports: [NotifierService],
})
export class NotifierModule {}
