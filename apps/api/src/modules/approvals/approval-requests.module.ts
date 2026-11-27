import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { ApprovalRequestsService } from './approval-requests.service';

/** Creating approval requests (A-15); deciding them is in ApprovalsModule. */
@Module({
  imports: [NotifierModule],
  providers: [ApprovalRequestsService],
  exports: [ApprovalRequestsService],
})
export class ApprovalRequestsModule {}
