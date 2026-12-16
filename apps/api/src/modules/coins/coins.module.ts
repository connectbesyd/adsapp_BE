import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { CodeSignupsService } from './code-signups.service';
import { AdminCoinsController, CodeLandingController, MyCoinsController } from './coins.controller';
import { CoinsAdminService } from './coins-admin.service';

/** Creator codes at sign-up and coins (CR-07 – CR-09, CR-17). */
@Module({
  imports: [NotifierModule],
  controllers: [CodeLandingController, MyCoinsController, AdminCoinsController],
  providers: [CodeSignupsService, CoinsAdminService],
  exports: [CodeSignupsService],
})
export class CoinsModule {}
