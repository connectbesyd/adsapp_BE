import { Module } from '@nestjs/common';
import { EventsController, InsightsController } from './analytics.controller';
import { EventsModule } from './events.module';
import { InsightsService } from './insights.service';

/** Browser events in, insights charts out (S-14, S-15). Flush and rollup run in the worker. */
@Module({
  imports: [EventsModule],
  controllers: [EventsController, InsightsController],
  providers: [InsightsService],
})
export class AnalyticsModule {}
