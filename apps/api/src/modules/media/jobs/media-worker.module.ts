import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { type Env } from '../../../config/env.schema';
import { MediaJob, type ProcessJobData } from './media-jobs';
import { MediaProcessService } from './media-process.service';

/**
 * Image processing. Only `media.process` runs here, so photo processing never
 * waits behind anything else; the sweeps run on the `maintenance` queue
 * (LIM-10). Images resized at once per worker: `MEDIA_CONCURRENCY` (~1 per
 * CPU); for more, run more workers with `WORKER_QUEUES=media` (LIM-8).
 */
@Processor(QueueName.MEDIA)
export class MediaProcessor extends WorkerHost implements OnApplicationBootstrap {
  constructor(
    private readonly processing: MediaProcessService,
    private readonly config: ConfigService<Env, true>,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    this.worker.concurrency = this.config.get('MEDIA_CONCURRENCY', { infer: true });
  }

  async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case MediaJob.PROCESS:
        return this.processing.run(job.data as ProcessJobData);
      case MediaJob.SWEEP:
        // Left over from before the sweep moved to the maintenance queue.
        return { skipped: 'the sweep runs on the maintenance queue' };
      default:
        throw new Error(`Unknown job ${job.name} on queue ${QueueName.MEDIA}`);
    }
  }
}

@Injectable()
export class MediaSchedules implements OnApplicationBootstrap {
  constructor(@InjectQueue(QueueName.MEDIA) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    // The daily sweep used to run here, taking a slot from photo processing.
    await this.queue.removeJobScheduler('media-sweep');
  }
}

/** Image processing; worker only (`WORKER_QUEUES` group `media`). */
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.MEDIA })],
  providers: [MediaProcessService, MediaProcessor, MediaSchedules],
  exports: [MediaProcessService],
})
export class MediaWorkerModule {}
