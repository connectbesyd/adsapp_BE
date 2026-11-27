import { Processor, WorkerHost } from '@nestjs/bullmq';
import { QueueName } from '@adsapp/shared';
import type { Job } from 'bullmq';
import {
  NotificationJob,
  type NotifyFollowersJobData,
  type PushJobData,
} from '../notification-jobs';
import { FollowerFanoutService } from './follower-fanout.service';
import { PushService } from './push.service';

/** Worker side of the `notifications` queue. */
@Processor(QueueName.NOTIFICATIONS, { concurrency: 4 })
export class NotificationJobsProcessor extends WorkerHost {
  constructor(
    private readonly fanout: FollowerFanoutService,
    private readonly push: PushService,
  ) {
    super();
  }

  async process(job: Job<NotifyFollowersJobData | PushJobData>): Promise<unknown> {
    switch (job.name) {
      case NotificationJob.NOTIFY_FOLLOWERS: {
        const fanoutJob = job as Job<NotifyFollowersJobData>;
        return this.fanout.run({
          data: fanoutJob.data,
          updateData: (data) => fanoutJob.updateData(data),
        });
      }
      case NotificationJob.PUSH:
        return this.push.send(job.data as PushJobData);
      default:
        throw new Error(`Unknown job ${job.name} on queue ${QueueName.NOTIFICATIONS}`);
    }
  }
}
