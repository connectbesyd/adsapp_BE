import { Module } from '@nestjs/common';
import { EventsModule } from '../analytics/events.module';
import { NotifierModule } from '../notifications/notifier.module';
import { WhatsappAlertsModule } from '../whatsapp/whatsapp-alerts.module';
import { OrdersController, ShopOrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { ShopOrdersService } from './shop-orders.service';

/** Home-delivery orders (U-16, U-17, S-11, S-12). */
@Module({
  imports: [NotifierModule, EventsModule, WhatsappAlertsModule],
  controllers: [OrdersController, ShopOrdersController],
  providers: [OrdersService, ShopOrdersService],
})
export class OrdersModule {}
