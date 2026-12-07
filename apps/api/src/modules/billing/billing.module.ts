import { Module } from '@nestjs/common';
import { ApprovalRequestsModule } from '../approvals/approval-requests.module';
import { LocalEventsModule } from '../local-events/local-events.module';
import { NotifierModule } from '../notifications/notifier.module';
import { WhatsappModule } from '../whatsapp/whatsapp.module';
import { AdminBillingController } from './admin-billing.controller';
import { BillingAdminService } from './billing-admin.service';
import { BillingCoreModule } from './billing-core.module';
import { BillingController, PlansController, WebhooksController } from './billing.controller';
import { EventCheckoutController, EventPricingController } from './event-checkout.controller';
import { CheckoutService } from './checkout.service';
import { EventPaymentsService } from './event-payments.service';
import { PlansService } from './plans.service';
import { RazorpayWebhookService } from './razorpay-webhook.service';
import { RevenueService } from './revenue.service';
import { SubscriptionsService } from './subscriptions.service';

/**
 * Plans, subscriptions, payments (S-04, A-06 – A-09) and event post payments
 * (U-31). Expiry runs in the worker.
 */
@Module({
  imports: [
    BillingCoreModule,
    ApprovalRequestsModule,
    LocalEventsModule,
    NotifierModule,
    WhatsappModule,
  ],
  controllers: [
    BillingController,
    PlansController,
    WebhooksController,
    AdminBillingController,
    EventPricingController,
    EventCheckoutController,
  ],
  providers: [
    CheckoutService,
    EventPaymentsService,
    SubscriptionsService,
    PlansService,
    RazorpayWebhookService,
    BillingAdminService,
    RevenueService,
  ],
  exports: [BillingAdminService, BillingCoreModule],
})
export class BillingModule {}
