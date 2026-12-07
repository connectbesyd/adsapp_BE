import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { BillingCoreModule } from '../billing-core.module';
import {
  CANCEL_REMOTE_JOB,
  type CancelRemoteJob,
  RemoteCancelService,
} from '../remote-cancel.service';
import { BillingExpiryService } from './billing-expiry.service';

const EXPIRE = 'billing.expire';

@Processor(QueueName.BILLING)
export class BillingJobsProcessor extends WorkerHost {
  constructor(
    private readonly expiry: BillingExpiryService,
    private readonly remoteCancel: RemoteCancelService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === EXPIRE) return this.expiry.run();
    if (job.name === CANCEL_REMOTE_JOB) {
      const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      return this.remoteCancel.retry(job.data as CancelRemoteJob, lastAttempt);
    }
    throw new Error(`Unknown job ${job.name} on queue ${QueueName.BILLING}`);
  }
}

@Injectable()
export class BillingSchedules implements OnApplicationBootstrap {
  constructor(@InjectQueue(QueueName.BILLING) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'billing-expire',
      { every: 15 * 60_000 },
      { name: EXPIRE, opts: { removeOnComplete: { count: 50 }, removeOnFail: { count: 200 } } },
    );
  }
}

/** Plan expiry every 15 minutes and Razorpay cancel retries (B2); worker only. */
@Module({
  imports: [BillingCoreModule, BullModule.registerQueue({ name: QueueName.BILLING })],
  providers: [BillingExpiryService, BillingJobsProcessor, BillingSchedules],
})
export class BillingWorkerModule {}
