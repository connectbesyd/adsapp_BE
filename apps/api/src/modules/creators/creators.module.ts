import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { VideosModule } from '../videos/videos.module';
import { CreatorAdminService } from './creator-admin.service';
import { CreatorApplicationsService } from './creator-applications.service';
import { CreatorDashboardService } from './creator-dashboard.service';
import {
  AdminCreatorsController,
  CreatorDashboardController,
  MyCreatorController,
  PublicCreatorsController,
} from './creators.controller';

/** The creator programme: applications, approval, codes, dashboard (CR-01 – CR-06, CR-15, CR-16). */
@Module({
  imports: [NotifierModule, VideosModule],
  controllers: [
    MyCreatorController,
    CreatorDashboardController,
    PublicCreatorsController,
    AdminCreatorsController,
  ],
  providers: [CreatorApplicationsService, CreatorAdminService, CreatorDashboardService],
})
export class CreatorsModule {}
