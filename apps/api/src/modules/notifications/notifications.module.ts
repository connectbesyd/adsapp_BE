import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { NotifierModule } from './notifier.module';

/** The bell and push tokens (U-13). Sending lives in NotifierModule; fan-out in the worker. */
@Module({
  imports: [NotifierModule],
  controllers: [NotificationsController],
  providers: [NotificationsService],
})
export class NotificationsModule {}
