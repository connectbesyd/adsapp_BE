import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { NotifierModule } from '../notifications/notifier.module';
import { ShopsModule } from '../shops/shops.module';
import { BannerReviewService } from './banner-review.service';
import { AdminBannersController, ShopBannersController } from './banners.controller';
import { BannersService } from './banners.service';

/** Area banners: Premium shops add them, managers review them (U-04, S-05, A-11c). */
@Module({
  imports: [CatalogModule, ShopsModule, NotifierModule],
  controllers: [ShopBannersController, AdminBannersController],
  providers: [BannersService, BannerReviewService],
})
export class BannersModule {}
