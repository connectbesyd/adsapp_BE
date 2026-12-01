import { Module } from '@nestjs/common';
import { ApprovalRequestsModule } from '../approvals/approval-requests.module';
import { NotifierModule } from '../notifications/notifier.module';
import { EventModerationController } from './event-moderation.controller';
import { EventModerationService } from './event-moderation.service';
import { ModerationController, ReportsController } from './moderation.controller';
import { ModerationService } from './moderation.service';
import { ReportsService } from './reports.service';
import { ShopStatusService } from './shop-status.service';

/**
 * Reports (U-20a, U-33), the moderation queues (A-11 shops, A-11b events) and
 * shop pause/suspend/restore (A-04).
 */
@Module({
  imports: [NotifierModule, ApprovalRequestsModule],
  controllers: [ReportsController, ModerationController, EventModerationController],
  providers: [ReportsService, ModerationService, ShopStatusService, EventModerationService],
  exports: [ModerationService, ShopStatusService, EventModerationService],
})
export class ModerationModule {}
