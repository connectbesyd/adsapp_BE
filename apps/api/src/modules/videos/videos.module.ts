import { Module } from '@nestjs/common';
import { BrowseModule } from '../browse/browse.module';
import { CatalogModule } from '../catalog/catalog.module';
import { NotifierModule } from '../notifications/notifier.module';
import { PlacesModule } from '../places/places.module';
import { ShopVideosService } from './shop-videos.service';
import { VideoModerationService } from './video-moderation.service';
import {
  ShopVideosController,
  VideoModerationController,
  VideosBrowseController,
  VideosController,
} from './videos.controller';
import { VideosBrowseService } from './videos-browse.service';
import { VideosService } from './videos.service';
import { YoutubeClient } from './youtube.client';

/** YouTube Shorts videos and creator reels (U-24 – U-27, S-20, A-11a, CR-05, CR-11). */
@Module({
  imports: [BrowseModule, CatalogModule, NotifierModule, PlacesModule],
  controllers: [
    VideosController,
    ShopVideosController,
    VideosBrowseController,
    VideoModerationController,
  ],
  providers: [
    YoutubeClient,
    VideosService,
    ShopVideosService,
    VideosBrowseService,
    VideoModerationService,
  ],
  exports: [YoutubeClient, VideosBrowseService],
})
export class VideosModule {}
