import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { EventFlushService } from './event-flush.service';
import { EventPartitionsService } from './event-partitions.service';
import { RollupService } from './rollup.service';

export const AnalyticsJob = {
  FLUSH: 'analytics.flush',
  ROLLUP: 'analytics.rollup',
  PARTITIONS: 'analytics.partitions',
} as const;

/** Worker side of the `analytics` queue. */
@Processor(QueueName.ANALYTICS)
export class AnalyticsJobsProcessor extends WorkerHost {
  constructor(
    private readonly flusher: EventFlushService,
    private readonly rollup: RollupService,
    private readonly partitions: EventPartitionsService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case AnalyticsJob.FLUSH:
        return this.flusher.flush();
      case AnalyticsJob.ROLLUP:
        // Write what is buffered first, so the rollup sees it.
        await this.flusher.flush();
        return this.rollup.run();
      case AnalyticsJob.PARTITIONS:
        return {
          created: await this.partitions.ensure(),
          dropped: await this.partitions.dropOld(),
        };
      default:
        throw new Error(`Unknown job ${job.name} on queue ${QueueName.ANALYTICS}`);
    }
  }
}

/** Registers the repeating jobs when the worker starts (idempotent: upsert by id). */
@Injectable()
export class AnalyticsSchedules implements OnApplicationBootstrap {
  private readonly logger = new Logger(AnalyticsSchedules.name);

  constructor(
    @InjectQueue(QueueName.ANALYTICS) private readonly queue: Queue,
    private readonly partitions: EventPartitionsService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Make sure this month's and the next months' event tables exist before
    // any flush; the nightly job below keeps them ahead.
    await this.partitions
      .ensure()
      .catch((error: unknown) => this.logger.error('Could not create event tables', error));
    const keep = { removeOnComplete: { count: 50 }, removeOnFail: { count: 200 } };
    await this.queue.upsertJobScheduler(
      'analytics-flush',
      { every: 10_000 },
      { name: AnalyticsJob.FLUSH, opts: { ...keep, attempts: 1 } },
    );
    await this.queue.upsertJobScheduler(
      'analytics-rollup',
      { every: 15 * 60_000 },
      { name: AnalyticsJob.ROLLUP, opts: keep },
    );
    await this.queue.upsertJobScheduler(
      'analytics-partitions',
      { pattern: '0 3 * * *', tz: 'Asia/Kolkata' },
      { name: AnalyticsJob.PARTITIONS, opts: keep },
    );
  }
}
