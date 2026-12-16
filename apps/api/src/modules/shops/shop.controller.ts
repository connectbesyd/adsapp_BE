import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  type DeliverySettings,
  type Media,
  type OwnerShop,
  ShopMediaKind,
  ShopPermission,
  type ShopStatusCard,
  type UploadTicket,
} from '@adsapp/shared';
import {
  CurrentShop,
  CurrentUser,
  type RequestUser,
  Roles,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { ShopDeliveryService } from './shop-delivery.service';
import { ShopLifecycleService } from './shop-lifecycle.service';
import { ShopMediaService } from './shop-media.service';
import { ShopProfileService } from './shop-profile.service';
import {
  DeliverySettingsDto,
  OwnerShopDto,
  PublishShopDto,
  CreateShopDto,
  ShopBasicsDto,
  ShopContactDto,
  ShopSocialDto,
  ShopDeliveryDto,
  ShopLocationDto,
  ShopPhotosDto,
  ShopStatusCardDto,
  MediaDto,
  ShopUploadDto,
  UploadConfirmDto,
  UploadTicketDto,
} from './shops.dto';

/**
 * The owner's shop (S-02, S-03): the details wizard, uploads, publish and the
 * status card. After publishing, the same step endpoints edit the Shop
 * profile. The shop always comes from the caller (@CurrentShop), never the URL.
 */
@ApiTags('shop dashboard')
@ApiBearerAuth()
@Controller('shop')
export class ShopController {
  constructor(
    private readonly profile: ShopProfileService,
    private readonly lifecycle: ShopLifecycleService,
    private readonly media: ShopMediaService,
    private readonly deliverySettings: ShopDeliveryService,
  ) {}

  @Post()
  @Roles('owner')
  @ApiOperation({
    summary: 'Wizard step 1 (Basics): create the shop',
    description:
      'One shop per owner. Status starts as setting_up. WhatsApp defaults to the verified phone. Upload the logo afterwards and save it with PUT /shop/basics. referralCode is optional (letters, numbers, -; saved in upper case, never changed later, seen by admins).',
  })
  @ApiCreatedResponse({ type: OwnerShopDto })
  @ApiConflictResponse({ description: 'SHOP_ALREADY_EXISTS' })
  create(@CurrentUser() user: RequestUser, @Body() body: CreateShopDto): Promise<OwnerShop> {
    return this.profile.create(user.id, body);
  }

  @Get()
  @ShopAccess(ShopPermission.VIEW_SHOP)
  @ApiOperation({ summary: 'The shop, with its status card (dashboard, wizard preview)' })
  @ApiOkResponse({ type: OwnerShopDto })
  get(@CurrentShop() shop: ShopAccessContext): Promise<OwnerShop> {
    return this.profile.get(shop.shopId);
  }

  @Get('status')
  @ShopAccess(ShopPermission.VIEW_SHOP)
  @ApiOperation({
    summary: 'The status card (S-03)',
    description:
      'setting_up (with the fields still missing), going_live (with goLiveAt for the countdown), live, paused or suspended (with the reason).',
  })
  @ApiOkResponse({ type: ShopStatusCardDto })
  status(@CurrentShop() shop: ShopAccessContext): Promise<ShopStatusCard> {
    return this.lifecycle.statusCard(shop.shopId);
  }

  @Put('basics')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({ summary: 'Wizard step 1 (Basics): name, category, description, logo' })
  @ApiOkResponse({ type: OwnerShopDto })
  basics(@CurrentShop() shop: ShopAccessContext, @Body() body: ShopBasicsDto): Promise<OwnerShop> {
    return this.profile.updateBasics(shop.shopId, body);
  }

  @Put('location')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Wizard step 2 (Location): map pin and address',
    description:
      'The pin can be anywhere in India; the pincode is required and must be a real one (VALIDATION_FAILED on pincode otherwise). It makes the shop part of that place.',
  })
  @ApiOkResponse({ type: OwnerShopDto })
  @ApiUnprocessableEntityResponse({ description: 'OUTSIDE_SERVICE_AREA (outside India)' })
  location(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ShopLocationDto,
  ): Promise<OwnerShop> {
    return this.profile.updateLocation(shop.shopId, body);
  }

  @Put('photos')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Wizard step 3 (Photos): shop-front photo (required), banner, gallery',
    description: 'Send the keys returned by POST /shop/uploads after each upload succeeds.',
  })
  @ApiOkResponse({ type: OwnerShopDto })
  @ApiUnprocessableEntityResponse({ description: 'MEDIA_INVALID' })
  photos(@CurrentShop() shop: ShopAccessContext, @Body() body: ShopPhotosDto): Promise<OwnerShop> {
    return this.profile.updatePhotos(shop.shopId, body);
  }

  @Put('contact')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({ summary: 'Wizard step 4 (Timings and contact)' })
  @ApiOkResponse({ type: OwnerShopDto })
  contact(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ShopContactDto,
  ): Promise<OwnerShop> {
    return this.profile.updateContact(shop.shopId, body);
  }

  @Put('social')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Instagram, Facebook, YouTube and LinkedIn links for the shop page',
    description: 'Every link is optional; a missing or empty one is cleared. Each must be a link to that platform.',
  })
  @ApiOkResponse({ type: OwnerShopDto })
  social(@CurrentShop() shop: ShopAccessContext, @Body() body: ShopSocialDto): Promise<OwnerShop> {
    return this.profile.updateSocial(shop.shopId, body);
  }

  @Get('delivery')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Delivery add-on status and delivery settings',
    description:
      'addon.active = false: show "Choose a package with Delivery" instead of the form. Orders are home delivery only.',
  })
  @ApiOkResponse({ type: DeliverySettingsDto })
  delivery(@CurrentShop() shop: ShopAccessContext): Promise<DeliverySettings> {
    return this.deliverySettings.get(shop.shopId);
  }

  @Put('delivery')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Save delivery settings (only with an active Delivery add-on)',
    description:
      'On/off, delivery hours, time to deliver, distance (max 30 km), fee, minimum order, free delivery above.',
  })
  @ApiOkResponse({ type: DeliverySettingsDto })
  @ApiForbiddenResponse({ description: 'DELIVERY_ADDON_REQUIRED { availableOnPlan }' })
  saveDelivery(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ShopDeliveryDto,
  ): Promise<DeliverySettings> {
    return this.deliverySettings.update(shop.shopId, body);
  }

  @Post('uploads')
  @HttpCode(200)
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Get a pre-signed URL to upload a shop image',
    description:
      'PUT the file to uploadUrl with the given headers (exactly `size` bytes), then send the key to POST /shop/uploads/confirm.',
  })
  @ApiOkResponse({ type: UploadTicketDto })
  upload(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ShopUploadDto,
  ): Promise<UploadTicket> {
    return this.media.createUpload(shop.shopId, body);
  }

  @Post('uploads/confirm')
  @HttpCode(200)
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Check and prepare an uploaded shop image',
    description:
      'After the PUT: the server checks it is a real picture, turns it upright, removes hidden data (GPS) and makes WebP sizes. Save the returned key in the matching step.',
  })
  @ApiOkResponse({ type: MediaDto })
  @ApiUnprocessableEntityResponse({ description: 'MEDIA_INVALID { field, reason }' })
  @ApiServiceUnavailableResponse({ description: 'MEDIA_NOT_READY: try again' })
  confirmUpload(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: UploadConfirmDto,
  ): Promise<Media> {
    return this.media.confirm(shop.shopId, Object.values(ShopMediaKind), body.key);
  }

  @Post('publish')
  @HttpCode(200)
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Wizard step 6: "Publish my shop"',
    description:
      'Moves setting_up → going_live; the shop goes live automatically after the wait (default 1 hour). No admin approval.',
  })
  @ApiOkResponse({ type: ShopStatusCardDto })
  @ApiConflictResponse({ description: 'SHOP_ALREADY_PUBLISHED' })
  @ApiUnprocessableEntityResponse({ description: 'SHOP_INCOMPLETE { missing }' })
  publish(
    @CurrentShop() shop: ShopAccessContext,
    @Body() _body: PublishShopDto,
  ): Promise<ShopStatusCard> {
    return this.lifecycle.publish(shop.shopId);
  }
}
