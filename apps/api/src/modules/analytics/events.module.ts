import { Module } from '@nestjs/common';
import { EventsService } from './events.service';

/** Recording analytics events; imported by modules that record claims, follows, orders… */
@Module({
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}
