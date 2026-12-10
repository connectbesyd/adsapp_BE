import { Processor, WorkerHost } from '@nestjs/bullmq';
import { type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QueueName } from '@adsapp/shared';
import type { Job } from 'bullmq';
import { type Env } from '../../../config/env.schema';
import {
  NotificationJob,
  type NotifyFollowersJobData,
  type PushJobData,
} from '../notification-jobs';
import { FollowerFanoutService } from './follower-fanout.service';
import { PushService } from './push.service';

/**
 * Worker side of the `notifications` queue. Jobs at once per worker:
 * `NOTIFY_CONCURRENCY`; for more, run more workers with
 * `WORKER_QUEUES=notifications` (audit LIM-17).
 */
@Processor(QueueName.NOTIFICATIONS)
export class NotificationJobsProcessor extends WorkerHost implements OnApplicationBootstrap {
  constructor(
    private readonly fanout: FollowerFanoutService,
    private readonly push: PushService,
    private readonly config: ConfigService<Env, true>,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    this.worker.concurrency = this.config.get('NOTIFY_CONCURRENCY', { infer: true });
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
