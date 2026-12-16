import { Global, Module } from '@nestjs/common';
import { AlertsModule } from '../alerts/alerts.module';
import { WhatsappClient } from './whatsapp.client';

/** Meta WhatsApp Cloud API client, for the API and the worker (S-25). */
@Global()
@Module({ imports: [AlertsModule], providers: [WhatsappClient], exports: [WhatsappClient] })
export class WhatsappClientModule {}
