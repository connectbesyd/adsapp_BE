import { Module } from '@nestjs/common';
import { PlacesModule } from '../places/places.module';
import { EventGoingController } from './event-going.controller';
import { EventGoingService } from './event-going.service';
import { LocalEventsController } from './local-events.controller';
import { LocalEventsService } from './local-events.service';

/** Posting paid local events (U-31, U-32) and "I'm going". Paying for them lives in BillingModule. */
@Module({
  imports: [PlacesModule],
  controllers: [LocalEventsController, EventGoingController],
  providers: [LocalEventsService, EventGoingService],
  exports: [LocalEventsService],
})
export class LocalEventsModule {}
