import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import {
  AdminReelRequestsController,
  CreatorReelRequestsController,
  ShopReelRequestsController,
} from './reel-requests.controller';
import { ReelRequestsService } from './reel-requests.service';

/** Reel requests from shops to nearby creators (CR-12 – CR-14). */
@Module({
  imports: [NotifierModule],
  controllers: [
    ShopReelRequestsController,
    CreatorReelRequestsController,
    AdminReelRequestsController,
  ],
  providers: [ReelRequestsService],
})
export class ReelRequestsModule {}
