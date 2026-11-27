import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifier.module';
import { FollowerFanoutService } from './follower-fanout.service';
import { NotificationJobsProcessor } from './notification-jobs.processor';
import { PushService } from './push.service';

/** Follower fan-out and push; imported only by WorkerModule. */
@Module({
  imports: [NotifierModule],
  providers: [FollowerFanoutService, PushService, NotificationJobsProcessor],
})
export class NotificationsWorkerModule {}
