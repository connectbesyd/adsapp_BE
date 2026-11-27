import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { ModerationModule } from '../moderation/moderation.module';
import { NotifierModule } from '../notifications/notifier.module';
import { ApprovalsController } from './approvals.controller';
import { ApprovalsService } from './approvals.service';

/** Deciding approval requests (A-15). */
@Module({
  imports: [BillingModule, ModerationModule, NotifierModule],
  controllers: [ApprovalsController],
  providers: [ApprovalsService],
})
export class ApprovalsModule {}
