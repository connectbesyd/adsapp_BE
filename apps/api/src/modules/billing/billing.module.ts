import { Module } from '@nestjs/common';
import { ApprovalRequestsModule } from '../approvals/approval-requests.module';
import { AdminBillingController } from './admin-billing.controller';
import { BillingAdminService } from './billing-admin.service';
import { BillingCoreModule } from './billing-core.module';
import { BillingController, PlansController, WebhooksController } from './billing.controller';
import { PlansService } from './plans.service';
import { RazorpayWebhookService } from './razorpay-webhook.service';
import { RevenueService } from './revenue.service';
import { SubscriptionsService } from './subscriptions.service';

/** Plans, subscriptions, payments (S-04, A-06 – A-09). Expiry runs in the worker. */
@Module({
  imports: [BillingCoreModule, ApprovalRequestsModule],
  controllers: [BillingController, PlansController, WebhooksController, AdminBillingController],
  providers: [
    SubscriptionsService,
    PlansService,
    RazorpayWebhookService,
    BillingAdminService,
    RevenueService,
  ],
  exports: [BillingAdminService, BillingCoreModule],
})
export class BillingModule {}
