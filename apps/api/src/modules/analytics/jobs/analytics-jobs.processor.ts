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

/** Worker side of the `analytics` queue: the event flush and the event tables. */
@Processor(QueueName.ANALYTICS)
export class AnalyticsJobsProcessor extends WorkerHost {
  constructor(
    private readonly flusher: EventFlushService,
    private readonly partitions: EventPartitionsService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case AnalyticsJob.FLUSH:
        return this.flusher.flush();
      case AnalyticsJob.PARTITIONS:
        return {
          created: await this.partitions.ensure(),
          dropped: await this.partitions.dropOld(),
        };
      case AnalyticsJob.ROLLUP:
        // Left over from before the rollup had its own queue (LIM-7): skip it.
        return { skipped: 'the rollup runs on the rollup queue' };
      default:
        throw new Error(`Unknown job ${job.name} on queue ${QueueName.ANALYTICS}`);
    }
  }
}

/**
 * Worker side of the `rollup` queue: one rollup at a time, on its own queue so
 * a slow rollup never stops the 10-second flush (audit LIM-7).
 */
@Processor(QueueName.ROLLUP)
export class RollupJobsProcessor extends WorkerHost {
  constructor(private readonly rollup: RollupService) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === AnalyticsJob.ROLLUP) return this.rollup.run();
    throw new Error(`Unknown job ${job.name} on queue ${QueueName.ROLLUP}`);
  }
}

/** Registers the repeating jobs when the worker starts (idempotent: upsert by id). */
@Injectable()
export class AnalyticsSchedules implements OnApplicationBootstrap {
  private readonly logger = new Logger(AnalyticsSchedules.name);

  constructor(
    @InjectQueue(QueueName.ANALYTICS) private readonly queue: Queue,
    @InjectQueue(QueueName.ROLLUP) private readonly rollupQueue: Queue,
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
    // The rollup used to share the flush's queue; that schedule is gone (LIM-7).
    await this.queue.removeJobScheduler('analytics-rollup');
    await this.rollupQueue.upsertJobScheduler(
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
