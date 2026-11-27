import { Module } from '@nestjs/common';
import { ApprovalRequestsModule } from '../approvals/approval-requests.module';
import { NotifierModule } from '../notifications/notifier.module';
import { ModerationController, ReportsController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { ReportsService } from './reports.service';
import { ShopStatusService } from './shop-status.service';

/** Reports (U-20a), the moderation queue (A-11) and shop pause/suspend/restore (A-04). */
@Module({
  imports: [NotifierModule, ApprovalRequestsModule],
  controllers: [ReportsController, ModerationController],
  providers: [ReportsService, ModerationService, ShopStatusService],
  exports: [ModerationService, ShopStatusService],
})
export class ModerationModule {}
