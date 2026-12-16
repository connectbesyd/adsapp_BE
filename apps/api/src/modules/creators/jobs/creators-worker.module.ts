import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { AlertsModule } from '../../../infra/alerts/alerts.module';
import { NotifierModule } from '../../notifications/notifier.module';
import { VideoRecheckService } from '../../videos/jobs/video-recheck.service';
import { YoutubeClient } from '../../videos/youtube.client';
import { CreatorJobsService } from './creator-jobs.service';

const POINTS = 'creators.points';
const SCREENSHOTS = 'creators.screenshots';
const VIDEO_RECHECK = 'videos.recheck';
const KEEP = { removeOnComplete: { count: 50 }, removeOnFail: { count: 200 } };

@Processor(QueueName.CREATORS)
export class CreatorJobsProcessor extends WorkerHost {
  constructor(
    private readonly creators: CreatorJobsService,
    private readonly videos: VideoRecheckService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === POINTS) return this.creators.points();
    if (job.name === SCREENSHOTS) return this.creators.deleteScreenshots();
    if (job.name === VIDEO_RECHECK) return this.videos.run();
    throw new Error(`Unknown job ${job.name} on queue ${QueueName.CREATORS}`);
  }
}

@Injectable()
export class CreatorSchedules implements OnApplicationBootstrap {
  constructor(@InjectQueue(QueueName.CREATORS) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'creators-points',
      { every: 15 * 60_000 },
      { name: POINTS, opts: KEEP },
    );
    await this.queue.upsertJobScheduler(
      'creators-screenshots',
      { pattern: '30 3 * * *', tz: 'Asia/Kolkata' },
      { name: SCREENSHOTS, opts: KEEP },
    );
    await this.queue.upsertJobScheduler(
      'videos-recheck',
      // Hourly; each run goes on until nothing is due or 45 minutes pass (LIM-14).
      { pattern: '5 * * * *', tz: 'Asia/Kolkata' },
      { name: VIDEO_RECHECK, opts: KEEP },
    );
  }
}

/** Points and spike alerts, screenshot clean-up, the hourly YouTube re-check; worker only. */
@Module({
  imports: [AlertsModule, NotifierModule, BullModule.registerQueue({ name: QueueName.CREATORS })],
  providers: [
    CreatorJobsService,
    VideoRecheckService,
    YoutubeClient,
    CreatorJobsProcessor,
    CreatorSchedules,
  ],
})
export class CreatorsWorkerModule {}
