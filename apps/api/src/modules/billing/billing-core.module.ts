import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import { NotifierModule } from '../notifications/notifier.module';
import { BillingSyncService } from './billing-sync.service';
import { InvoiceService } from './invoice.service';
import { LatePaymentService } from './late-payment.service';
import { OrderPaymentsService } from './order-payments.service';
import { RazorpayClient } from './razorpay.client';
import { RemoteCancelService } from './remote-cancel.service';
import { SubscriptionEventsService } from './subscription-events.service';

/**
 * Billing state changes shared by the API (checkout, webhooks, admin) and the
 * worker (expiry, Razorpay cancel retries). The billing queue is registered
 * here so the API can queue `billing.cancel-remote`; only the worker runs it.
 */
@Module({
  imports: [NotifierModule, BullModule.registerQueue({ name: QueueName.BILLING })],
  providers: [
    RazorpayClient,
    BillingSyncService,
    InvoiceService,
    SubscriptionEventsService,
    RemoteCancelService,
    LatePaymentService,
    OrderPaymentsService,
  ],
  exports: [
    RazorpayClient,
    BillingSyncService,
    InvoiceService,
    SubscriptionEventsService,
    RemoteCancelService,
    OrderPaymentsService,
  ],
})
export class BillingCoreModule {}
