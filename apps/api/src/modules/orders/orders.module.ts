import { Module } from '@nestjs/common';
import { EventsModule } from '../analytics/events.module';
import { NotifierModule } from '../notifications/notifier.module';
import { OrdersController, ShopOrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { ShopOrdersService } from './shop-orders.service';

/** Home-delivery orders (U-16, U-17, S-11, S-12). */
@Module({
  imports: [NotifierModule, EventsModule],
  controllers: [OrdersController, ShopOrdersController],
  providers: [OrdersService, ShopOrdersService],
})
export class OrdersModule {}
