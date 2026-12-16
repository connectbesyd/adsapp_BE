import { Module } from '@nestjs/common';
import { EventsModule } from '../analytics/events.module';
import { AuthModule } from '../auth/auth.module';
import { CoinsModule } from '../coins/coins.module';
import { FollowsService } from './follows.service';
import { LocationsService } from './locations.service';
import { FollowsController, ProfileController } from './profile.controller';
import { ProfileService } from './profile.service';

/** Profile, saved locations, follows and account deletion (U-12, U-18, U-20). */
@Module({
  imports: [AuthModule, EventsModule, CoinsModule],
  controllers: [ProfileController, FollowsController],
  providers: [ProfileService, LocationsService, FollowsService],
})
export class ProfileModule {}
