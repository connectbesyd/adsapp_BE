import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingCoreModule } from '../billing/billing-core.module';
import { NotifierModule } from '../notifications/notifier.module';
import { AdminWhatsappController } from './admin-whatsapp.controller';
import { WhatsappController } from './whatsapp.controller';
import { WhatsappAdminService } from './whatsapp-admin.service';
import { WhatsappAlertsModule } from './whatsapp-alerts.module';
import { WhatsappRechargeService } from './whatsapp-recharge.service';
import { WhatsappSettingsService } from './whatsapp-settings.service';
import { WhatsappWebhookController } from './whatsapp-webhook.controller';
import { WhatsappWebhookService } from './whatsapp-webhook.service';

/**
 * WhatsApp order alerts (S-25): the owner's settings and credits, buying
 * packs, the admin side and Meta's webhook. Sending runs in the worker
 * (WhatsappWorkerModule); orders queue alerts through WhatsappAlertsModule.
 * Exports the recharge service for the Razorpay webhook.
 */
@Module({
  imports: [AuthModule, BillingCoreModule, NotifierModule, WhatsappAlertsModule],
  controllers: [WhatsappController, AdminWhatsappController, WhatsappWebhookController],
  providers: [
    WhatsappSettingsService,
    WhatsappRechargeService,
    WhatsappAdminService,
    WhatsappWebhookService,
  ],
  exports: [WhatsappRechargeService],
})
export class WhatsappModule {}
