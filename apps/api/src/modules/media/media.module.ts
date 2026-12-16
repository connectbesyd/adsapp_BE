import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import { MediaService } from './media.service';

/** Uploaded photos (API side): issue, confirm and check. Processing runs in the worker. */
@Global()
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.MEDIA }, { name: QueueName.MAINTENANCE })],
  providers: [MediaService],
  exports: [MediaService],
})
export class MediaModule {}
