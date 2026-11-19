import { Processor, WorkerHost } from '@nestjs/bullmq';
import { QueueName } from '@adsapp/shared';
import type { Job } from 'bullmq';
import { type GoLiveJobData, ShopJob } from './shop-jobs';
import { ShopGoLiveService } from './shop-go-live.service';

/** Worker side of the `shops` queue. */
@Processor(QueueName.SHOPS)
export class ShopJobsProcessor extends WorkerHost {
  constructor(private readonly goLive: ShopGoLiveService) {
    super();
  }

  async process(job: Job<GoLiveJobData>): Promise<boolean> {
    switch (job.name) {
      case ShopJob.GO_LIVE:
        return this.goLive.run(job.data.shopId);
      default:
        throw new Error(`Unknown job ${job.name} on queue ${QueueName.SHOPS}`);
    }
  }
}
