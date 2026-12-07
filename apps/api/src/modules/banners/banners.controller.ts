import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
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
  adminBannerPageSchema,
  adminBannerQuerySchema,
  adminBannerSchema,
  type AdminBanner,
  type AdminBannerPage,
  bannerActionSchema,
  bannerInputSchema,
  type OwnerBanner,
  type OwnerBannerList,
  ownerBannerListSchema,
  ownerBannerSchema,
  ShopPermission,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import {
  CurrentShop,
  CurrentUser,
  type RequestUser,
  Roles,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { BannerReviewService } from './banner-review.service';
import { BannersService } from './banners.service';

class BannerInputDto extends createZodDto(bannerInputSchema) {}
class OwnerBannerDto extends createZodDto(ownerBannerSchema) {}
class OwnerBannerListDto extends createZodDto(ownerBannerListSchema) {}
class AdminBannerQueryDto extends createZodDto(adminBannerQuerySchema) {}
class AdminBannerDto extends createZodDto(adminBannerSchema) {}
class AdminBannerPageDto extends createZodDto(adminBannerPageSchema) {}
class BannerActionDto extends createZodDto(bannerActionSchema) {}

const uuid = () => new ParseUUIDPipe();

/** The shop's area banners, shown near the shop (U-04, S-05): Premium packages only, owner only. */
@ApiTags('shop dashboard / banners')
@ApiBearerAuth()
@ShopAccess(ShopPermission.MANAGE_PROFILE)
@Controller('shop/banners')
export class ShopBannersController {
  constructor(private readonly banners: BannersService) {}

  @Get()
  @ApiOperation({
    summary: 'All banners, newest first, with their state and the banners in use / allowed',
  })
  @ApiOkResponse({ type: OwnerBannerListDto })
  list(@CurrentShop() shop: ShopAccessContext): Promise<OwnerBannerList> {
    return this.banners.list(shop.shopId);
  }

  @Post()
  @ApiOperation({
    summary: 'Add a banner; it waits for review',
    description:
      'Upload a 1600 × 600 image with POST /shop/uploads (kind area_banner) and send its key. Optionally open one of your current offers (the banner must end by the offer’s end). Runs up to 30 days. Shows at the top of the feed for people near your shop (within the bannerReachKm setting, default 10 km) once a manager approves it.',
  })
  @ApiCreatedResponse({ type: OwnerBannerDto })
  @ApiForbiddenResponse({
    description:
      'PLAN_LIMIT_REACHED { resource: banner, limit } (limit 0 unless Premium); SHOP_SUSPENDED',
  })
  @ApiUnprocessableEntityResponse({ description: 'MEDIA_INVALID: the image key' })
  create(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: BannerInputDto,
  ): Promise<OwnerBanner> {
    return this.banners.create(shop.shopId, body);
  }

  @Put(':id')
  @ApiOperation({
    summary: 'Change a banner; it goes back to review',
    description: 'Waiting, approved or rejected banners only; not once paused, removed or ended.',
  })
  @ApiOkResponse({ type: OwnerBannerDto })
  @ApiConflictResponse({ description: 'BANNER_STATE_INVALID { status }' })
  update(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', uuid()) id: string,
    @Body() body: BannerInputDto,
  ): Promise<OwnerBanner> {
    return this.banners.update(shop.shopId, id, body);
  }

  @Post(':id/end')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stop showing the banner now (frees its slot)' })
  @ApiOkResponse({ type: OwnerBannerDto })
  end(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', uuid()) id: string,
  ): Promise<OwnerBanner> {
    return this.banners.end(shop.shopId, id);
  }
}

/** Banner review (A-11c). Everyone on the team sees it; managers and above act. */
@ApiTags('admin / moderation')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager', 'support')
@Controller('admin/banners')
export class AdminBannersController {
  constructor(private readonly review: BannerReviewService) {}

  @Get()
  @ApiOperation({
    summary: 'Banners by status (default: waiting for review, oldest first)',
  })
  @ApiOkResponse({ type: AdminBannerPageDto })
  queue(@Query() q: AdminBannerQueryDto): Promise<AdminBannerPage> {
    return this.review.queue(q);
  }

  @Get(':id')
  @ApiOkResponse({ type: AdminBannerDto })
  detail(@Param('id', uuid()) id: string): Promise<AdminBanner> {
    return this.review.detail(id);
  }

  @Roles('super_admin', 'admin', 'manager')
  @Post(':id/action')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve, reject, pause, restore or remove',
    description:
      'approve / reject: waiting banners; pause: approved; restore: paused; remove: any but removed (for good). A reason is required except to approve or restore. The owner is told.',
  })
  @ApiOkResponse({ type: AdminBannerDto })
  @ApiConflictResponse({ description: 'BANNER_STATE_INVALID { status }' })
  act(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: BannerActionDto,
    @Req() req: Request,
  ): Promise<AdminBanner> {
    return this.review.act(actor.id, id, body, clientInfo(req).ip);
  }
}
