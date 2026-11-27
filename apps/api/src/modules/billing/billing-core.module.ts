import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { BillingSyncService } from './billing-sync.service';
import { InvoiceService } from './invoice.service';
import { RazorpayClient } from './razorpay.client';
import { SubscriptionEventsService } from './subscription-events.service';

/** Billing state changes shared by the API (checkout, webhooks, admin) and the worker (expiry). */
@Module({
  imports: [NotifierModule],
  providers: [RazorpayClient, BillingSyncService, InvoiceService, SubscriptionEventsService],
  exports: [RazorpayClient, BillingSyncService, InvoiceService, SubscriptionEventsService],
})
export class BillingCoreModule {}
