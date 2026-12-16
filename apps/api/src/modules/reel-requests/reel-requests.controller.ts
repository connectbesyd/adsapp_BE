import {
  Body,
  Controller,
  Delete,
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
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  creatorReasonSchema,
  type CreatorReelRequestPage,
  creatorReelRequestPageSchema,
  creatorReelRequestQuerySchema,
  type Media,
  reelRequestContactSchema,
  reelRequestInputSchema,
  reelRequestUploadSchema,
  ShopPermission,
  type ShopReelRequest,
  type ShopReelRequestList,
  shopReelRequestListSchema,
  shopReelRequestSchema,
  type UploadTicket,
  uploadTicketSchema,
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
import { MediaDto, UploadConfirmDto } from '../shops/shops.dto';
import { ReelRequestsService } from './reel-requests.service';

class ReelRequestInputDto extends createZodDto(reelRequestInputSchema) {}
class ReelRequestUploadDto extends createZodDto(reelRequestUploadSchema) {}
class ReelRequestUploadTicketDto extends createZodDto(uploadTicketSchema) {}
class ShopReelRequestDto extends createZodDto(shopReelRequestSchema) {}
class ShopReelRequestListDto extends createZodDto(shopReelRequestListSchema) {}
class CreatorReelRequestQueryDto extends createZodDto(creatorReelRequestQuerySchema) {}
class CreatorReelRequestPageDto extends createZodDto(creatorReelRequestPageSchema) {}
class ReelRequestContactDto extends createZodDto(reelRequestContactSchema) {}
class ReelRequestRemoveDto extends createZodDto(creatorReasonSchema) {}

const uuid = () => new ParseUUIDPipe();

/** The shop's reel requests (CR-12). Owner only. */
@ApiTags('shop dashboard / reel requests')
@ApiBearerAuth()
@ShopAccess(ShopPermission.MANAGE_PROFILE)
@Controller('shop/reel-requests')
export class ShopReelRequestsController {
  constructor(private readonly requests: ReelRequestsService) {}

  @Post('uploads')
  @ApiOkResponse({ type: ReelRequestUploadTicketDto })
  upload(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ReelRequestUploadDto,
  ): Promise<UploadTicket> {
    return this.requests.upload(shop.shopId, body);
  }

  @Post('uploads/confirm')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Check and prepare an uploaded photo',
    description: 'After the PUT. Send the returned key in `images`.',
  })
  @ApiOkResponse({ type: MediaDto })
  @ApiUnprocessableEntityResponse({ description: 'MEDIA_INVALID { field, reason }' })
  @ApiServiceUnavailableResponse({ description: 'MEDIA_NOT_READY: try again' })
  confirmUpload(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: UploadConfirmDto,
  ): Promise<Media> {
    return this.requests.confirmUpload(shop.shopId, body.key);
  }

  @Get()
  @ApiOperation({ summary: 'My requests with views and Call / WhatsApp taps' })
  @ApiOkResponse({ type: ShopReelRequestListDto })
  list(@CurrentShop() shop: ShopAccessContext): Promise<ShopReelRequestList> {
    return this.requests.list(shop.shopId);
  }

  @Post()
  @ApiOperation({ summary: 'Ask nearby creators for a reel (free; Adsapp isn’t part of the deal)' })
  @ApiOkResponse({ type: ShopReelRequestDto })
  @ApiConflictResponse({ description: 'REEL_REQUEST_LIMIT { limit }' })
  create(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ReelRequestInputDto,
  ): Promise<ShopReelRequest> {
    return this.requests.create(shop.shopId, body);
  }

  @Put(':id')
  @ApiOkResponse({ type: ShopReelRequestDto })
  update(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', uuid()) id: string,
    @Body() body: ReelRequestInputDto,
  ): Promise<ShopReelRequest> {
    return this.requests.update(shop.shopId, id, body);
  }

  @Post(':id/close')
  @HttpCode(200)
  @ApiOkResponse({ type: ShopReelRequestDto })
  close(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', uuid()) id: string,
  ): Promise<ShopReelRequest> {
    return this.requests.close(shop.shopId, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', uuid()) id: string,
  ): Promise<void> {
    await this.requests.remove(shop.shopId, id);
  }
}

/** Reel requests for creators (CR-13): approved creators only. */
@ApiTags('creators')
@ApiBearerAuth()
@Roles('user')
@Controller('creator/reel-requests')
export class CreatorReelRequestsController {
  constructor(private readonly requests: ReelRequestsService) {}

  @Get()
  @ApiOperation({ summary: 'Open requests of live shops in the radius, nearest first' })
  @ApiOkResponse({ type: CreatorReelRequestPageDto })
  list(
    @CurrentUser() user: RequestUser,
    @Query() q: CreatorReelRequestQueryDto,
  ): Promise<CreatorReelRequestPage> {
    return this.requests.forCreator(user.id, q);
  }

  @Post(':id/view')
  @HttpCode(204)
  @ApiOperation({ summary: 'Opened a request (counted once a day)' })
  async view(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<void> {
    await this.requests.viewed(user.id, id);
  }

  @Post(':id/contact')
  @HttpCode(204)
  @ApiOperation({ summary: 'Tapped Call or WhatsApp (counted once a day)' })
  async contact(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() _body: ReelRequestContactDto,
  ): Promise<void> {
    await this.requests.contacted(user.id, id);
  }
}

/** Removing a reported reel request (CR-14). Managers and above. */
@ApiTags('admin / moderation')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager')
@Controller('admin/moderation/reel-requests')
export class AdminReelRequestsController {
  constructor(private readonly requests: ReelRequestsService) {}

  @Post(':id/remove')
  @HttpCode(204)
  @ApiOperation({ summary: 'Remove a request; its open reports are settled and the owner told' })
  async remove(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: ReelRequestRemoveDto,
    @Req() req: Request,
  ): Promise<void> {
    await this.requests.adminRemove(actor.id, id, body.reason, clientInfo(req).ip);
  }
}
