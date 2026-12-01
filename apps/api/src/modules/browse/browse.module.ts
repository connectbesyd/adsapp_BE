import { Module } from '@nestjs/common';
import { BrowseController } from './browse.controller';
import { BrowseService } from './browse.service';
import { EventsBrowseService } from './events-browse.service';
import { PublicShopService } from './public-shop.service';

/** Guest browsing: feed, shops, banners, events, shop, offer and event pages (U-04 – U-10, U-19, U-30). */
@Module({
  controllers: [BrowseController],
  providers: [BrowseService, PublicShopService, EventsBrowseService],
})
export class BrowseModule {}
