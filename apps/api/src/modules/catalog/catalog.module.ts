import { Module } from '@nestjs/common';
import { NotifierModule } from '../notifications/notifier.module';
import { ShopsModule } from '../shops/shops.module';
import { ItemsController } from './items.controller';
import { ItemsService } from './items.service';
import { OffersController } from './offers.controller';
import { OffersService } from './offers.service';
import { PlanLimitService } from './plan-limit.service';

/** Items, offers and coupons from the shop's side (S-05 – S-09). */
@Module({
  imports: [ShopsModule, NotifierModule],
  controllers: [ItemsController, OffersController],
  providers: [ItemsService, OffersService, PlanLimitService],
  exports: [PlanLimitService],
})
export class CatalogModule {}
