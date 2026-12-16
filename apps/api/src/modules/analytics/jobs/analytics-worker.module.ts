import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import {
  AnalyticsJobsProcessor,
  AnalyticsSchedules,
  RollupJobsProcessor,
} from './analytics-jobs.processor';
import { EventFlushService } from './event-flush.service';
import { EventPartitionsService } from './event-partitions.service';
import { RollupService } from './rollup.service';

/**
 * Event flush (every 10 s), the insights rollup (every 15 min, its own queue)
 * and the monthly event tables (nightly, and when the worker starts); worker only.
 */
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.ANALYTICS }, { name: QueueName.ROLLUP })],
  providers: [
    EventFlushService,
    EventPartitionsService,
    RollupService,
    AnalyticsJobsProcessor,
    RollupJobsProcessor,
    AnalyticsSchedules,
  ],
})
export class AnalyticsWorkerModule {}
