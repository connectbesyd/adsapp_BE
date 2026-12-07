import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { MediaJob, type ProcessJobData } from './media-jobs';
import { MediaProcessService } from './media-process.service';
import { MediaSweepService } from './media-sweep.service';

/** At most this many images are resized at once (memory on a small droplet). */
const CONCURRENCY = 2;

@Processor(QueueName.MEDIA, { concurrency: CONCURRENCY })
export class MediaProcessor extends WorkerHost {
  constructor(
    private readonly processing: MediaProcessService,
    private readonly sweeper: MediaSweepService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case MediaJob.PROCESS:
        return this.processing.run(job.data as ProcessJobData);
      case MediaJob.SWEEP:
        return this.sweeper.sweep();
      default:
        throw new Error(`Unknown job ${job.name} on queue ${QueueName.MEDIA}`);
    }
  }
}

@Injectable()
export class MediaSchedules implements OnApplicationBootstrap {
  constructor(@InjectQueue(QueueName.MEDIA) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'media-sweep',
      { pattern: '30 4 * * *', tz: 'Asia/Kolkata' },
      {
        name: MediaJob.SWEEP,
        opts: { attempts: 1, removeOnComplete: { count: 30 }, removeOnFail: { count: 30 } },
      },
    );
  }
}

/** Image processing and the daily sweep of unused files; worker only. */
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.MEDIA })],
  providers: [MediaProcessService, MediaSweepService, MediaProcessor, MediaSchedules],
  exports: [MediaProcessService],
})
export class MediaWorkerModule {}
