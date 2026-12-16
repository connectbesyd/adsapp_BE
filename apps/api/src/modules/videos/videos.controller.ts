import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  adminVideoDetailSchema,
  adminVideoPageSchema,
  adminVideoQuerySchema,
  type AdminVideoDetail,
  type AdminVideoPage,
  type MyVideo,
  type MyVideoList,
  myVideoListSchema,
  myVideoSchema,
  ShopPermission,
  type ShopVideoList,
  shopVideoInputSchema,
  shopVideoListSchema,
  shopVideoUpdateSchema,
  videoActionSchema,
  type VideoCard,
  videoCardSchema,
  videoCorrectionSchema,
  type VideoFeedPage,
  videoFeedPageSchema,
  videoFeedQuerySchema,
  videoInputSchema,
  type VideoList,
  videoListSchema,
  type VideoPreview,
  videoPreviewInputSchema,
  videoPreviewSchema,
  videoUpdateSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import {
  CurrentShop,
  CurrentUser,
  Public,
  type RequestUser,
  Roles,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { ShopVideosService } from './shop-videos.service';
import { VideoModerationService } from './video-moderation.service';
import { VideosBrowseService } from './videos-browse.service';
import { VideosService } from './videos.service';
import { BrowseRateLimitGuard } from '../../common/rate-limit/browse-rate-limit.guard';

class VideoPreviewInputDto extends createZodDto(videoPreviewInputSchema) {}
class VideoPreviewDto extends createZodDto(videoPreviewSchema) {}
class VideoInputDto extends createZodDto(videoInputSchema) {}
class VideoUpdateDto extends createZodDto(videoUpdateSchema) {}
class MyVideoDto extends createZodDto(myVideoSchema) {}
class MyVideoListDto extends createZodDto(myVideoListSchema) {}
class ShopVideoInputDto extends createZodDto(shopVideoInputSchema) {}
class ShopVideoUpdateDto extends createZodDto(shopVideoUpdateSchema) {}
class ShopVideoListDto extends createZodDto(shopVideoListSchema) {}
class VideoFeedQueryDto extends createZodDto(videoFeedQuerySchema) {}
class VideoFeedPageDto extends createZodDto(videoFeedPageSchema) {}
class VideoCardDto extends createZodDto(videoCardSchema) {}
class VideoListDto extends createZodDto(videoListSchema) {}
class AdminVideoQueryDto extends createZodDto(adminVideoQuerySchema) {}
class AdminVideoPageDto extends createZodDto(adminVideoPageSchema) {}
class AdminVideoDetailDto extends createZodDto(adminVideoDetailSchema) {}
class VideoActionDto extends createZodDto(videoActionSchema) {}
class VideoCorrectionDto extends createZodDto(videoCorrectionSchema) {}

const uuid = () => new ParseUUIDPipe();

/** Posting and "My videos" (U-25, U-26, CR-05). End users and owners, not staff. */
@ApiTags('videos')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('videos')
export class VideosController {
  constructor(private readonly videos: VideosService) {}

  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check a YouTube Shorts link: title, thumbnail, channel' })
  @ApiOkResponse({ type: VideoPreviewDto })
  @ApiUnprocessableEntityResponse({ description: 'VIDEO_LINK_INVALID or VIDEO_UNAVAILABLE' })
  preview(
    @CurrentUser() user: RequestUser,
    @Body() body: VideoPreviewInputDto,
  ): Promise<VideoPreview> {
    return this.videos.preview(user.id, body.url);
  }

  @Post()
  @ApiOperation({
    summary: 'Post a video (a reel, once the creator programme is on)',
    description:
      'Live at once. With the programme on only approved creators post, from their own channel. A video tagged to the owner’s own shop becomes a shop video (plan limit, shop pin).',
  })
  @ApiCreatedResponse({ type: MyVideoDto })
  @ApiForbiddenResponse({
    description: 'CREATOR_REQUIRED, VIDEO_POSTING_BLOCKED or PLAN_LIMIT_REACHED',
  })
  @ApiConflictResponse({ description: 'VIDEO_ALREADY_POSTED' })
  @ApiUnprocessableEntityResponse({
    description:
      'VIDEO_LINK_INVALID, VIDEO_UNAVAILABLE, VIDEO_NOT_FROM_CHANNEL or OUTSIDE_SERVICE_AREA',
  })
  create(@CurrentUser() user: RequestUser, @Body() body: VideoInputDto): Promise<MyVideo> {
    return this.videos.create(user, body);
  }

  @Get('mine')
  @ApiOperation({ summary: 'My videos with their status, and whether I may post now' })
  @ApiOkResponse({ type: MyVideoListDto })
  mine(@CurrentUser() user: RequestUser): Promise<MyVideoList> {
    return this.videos.mine(user.id);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Edit caption, place, shop tag or Paid partnership (not the link)' })
  @ApiOkResponse({ type: MyVideoDto })
  update(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: VideoUpdateDto,
  ): Promise<MyVideo> {
    return this.videos.update(user, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<void> {
    await this.videos.remove(user.id, id);
  }
}

/** Shop videos (S-20): the owner only, limited by the plan. */
@ApiTags('shop dashboard / videos')
@ApiBearerAuth()
@ShopAccess(ShopPermission.MANAGE_PROFILE)
@Controller('shop/videos')
export class ShopVideosController {
  constructor(private readonly videos: ShopVideosService) {}

  @Get()
  @ApiOkResponse({ type: ShopVideoListDto })
  list(@CurrentShop() shop: ShopAccessContext): Promise<ShopVideoList> {
    return this.videos.list(shop.shopId);
  }

  @Post()
  @ApiOperation({ summary: 'Add a YouTube Shorts link; placed at the shop’s pin' })
  @ApiCreatedResponse({ type: MyVideoDto })
  @ApiForbiddenResponse({ description: 'PLAN_LIMIT_REACHED { resource: shop_video }' })
  create(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Body() body: ShopVideoInputDto,
  ): Promise<MyVideo> {
    return this.videos.create(shop.shopId, user.id, body);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit the caption, or hide / show it (showing takes a plan slot)' })
  @ApiOkResponse({ type: MyVideoDto })
  update(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', uuid()) id: string,
    @Body() body: ShopVideoUpdateDto,
  ): Promise<MyVideo> {
    return this.videos.update(shop.shopId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', uuid()) id: string,
  ): Promise<void> {
    await this.videos.remove(shop.shopId, id);
  }
}

/** The Videos tab and video pages (U-24, CR-11). No login needed. */
@ApiTags('browse')
@Controller('browse')
@UseGuards(BrowseRateLimitGuard)
export class VideosBrowseController {
  constructor(private readonly videos: VideosBrowseService) {}

  @Public()
  @Get('videos')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({
    summary: 'Videos in the radius: popular (creator points), nearest or newest; 20 per page',
  })
  @ApiOkResponse({ type: VideoFeedPageDto })
  feed(@Query() q: VideoFeedQueryDto): Promise<VideoFeedPage> {
    return this.videos.feed(q);
  }

  @Public()
  @Get('videos/:id')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOkResponse({ type: VideoCardDto })
  page(@Param('id', uuid()) id: string): Promise<VideoCard> {
    return this.videos.page(id);
  }

  @Public()
  @Get('shops/:slug/videos')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ summary: 'Videos tagged to a shop, newest first' })
  @ApiOkResponse({ type: VideoListDto })
  ofShop(@Param('slug') slug: string): Promise<VideoList> {
    return this.videos.ofShop(slug);
  }
}

/** Video moderation (A-11a). Everyone on the team sees it; managers and above act. */
@ApiTags('admin / moderation')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager', 'support')
@Controller('admin/moderation/videos')
export class VideoModerationController {
  constructor(private readonly moderation: VideoModerationService) {}

  @Get()
  @ApiOperation({ summary: 'Reported videos, most reporters first (view=all: every video)' })
  @ApiOkResponse({ type: AdminVideoPageDto })
  queue(@Query() q: AdminVideoQueryDto): Promise<AdminVideoPage> {
    return this.moderation.queue(q);
  }

  @Get(':id')
  @ApiOkResponse({ type: AdminVideoDetailDto })
  detail(@Param('id', uuid()) id: string): Promise<AdminVideoDetail> {
    return this.moderation.detail(id);
  }

  @Roles('super_admin', 'admin', 'manager')
  @Post(':id/action')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Dismiss reports, hide, restore, remove, or stop / allow the poster posting',
    description: 'Settles open reports; the poster and reporters are told.',
  })
  @ApiOkResponse({ type: AdminVideoDetailDto })
  act(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: VideoActionDto,
    @Req() req: Request,
  ): Promise<AdminVideoDetail> {
    return this.moderation.act(actor.id, id, body, clientInfo(req).ip);
  }

  @Roles('super_admin', 'admin', 'manager')
  @Put(':id')
  @ApiOperation({ summary: 'Correct the place or the shop tag' })
  @ApiOkResponse({ type: AdminVideoDetailDto })
  correct(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: VideoCorrectionDto,
    @Req() req: Request,
  ): Promise<AdminVideoDetail> {
    return this.moderation.correct(actor.id, id, body, clientInfo(req).ip);
  }
}
