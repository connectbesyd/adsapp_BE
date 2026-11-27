import { Module } from '@nestjs/common';
import { BrowseController } from './browse.controller';
import { BrowseService } from './browse.service';
import { PublicShopService } from './public-shop.service';

/** Guest browsing: feed, shops, banners, shop and offer pages (U-04 – U-10, U-19). */
@Module({
  controllers: [BrowseController],
  providers: [BrowseService, PublicShopService],
})
export class BrowseModule {}
