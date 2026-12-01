import { Module } from '@nestjs/common';
import { PlacesModule } from '../places/places.module';
import { LocalEventsController } from './local-events.controller';
import { LocalEventsService } from './local-events.service';

/** Posting paid local events (U-31, U-32). Paying for them lives in BillingModule. */
@Module({
  imports: [PlacesModule],
  controllers: [LocalEventsController],
  providers: [LocalEventsService],
  exports: [LocalEventsService],
})
export class LocalEventsModule {}
