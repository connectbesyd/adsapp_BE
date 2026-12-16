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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { type OwnerOffer, type OwnerOfferList, ShopPermission } from '@adsapp/shared';
import { CurrentShop, ShopAccess, type ShopAccessContext } from '../auth/decorators';
import {
  CatalogListQueryDto,
  CouponInputDto,
  OfferInputDto,
  OwnerOfferDto,
  OwnerOfferListDto,
} from './catalog.dto';
import { OffersService } from './offers.service';

const id = () => new ParseUUIDPipe();

/** Offers and their coupon (S-08, S-09). Owner and staff. */
@ApiTags('shop dashboard / offers')
@ApiBearerAuth()
@ShopAccess(ShopPermission.MANAGE_CATALOG)
@Controller('shop/offers')
export class OffersController {
  constructor(private readonly offers: OffersService) {}

  @Get()
  @ApiOperation({
    summary: 'Offers with their state and coupon, 50 per page',
    description:
      'Drafts, live, scheduled and paused offers first, then ended and removed ones; newest first inside each (LIM-15).',
  })
  @ApiOkResponse({ type: OwnerOfferListDto })
  list(
    @CurrentShop() shop: ShopAccessContext,
    @Query() query: CatalogListQueryDto,
  ): Promise<OwnerOfferList> {
    return this.offers.list(shop.shopId, query.page);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'One offer with its state, coupon and linked items',
    description:
      "For the edit screen. NOT_FOUND for another shop's offer and for a post the cleanup job already deleted.",
  })
  @ApiOkResponse({ type: OwnerOfferDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND' })
  get(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', id()) offerId: string,
  ): Promise<OwnerOffer> {
    return this.offers.get(shop.shopId, offerId);
  }

  @Post()
  @ApiOperation({
    summary: 'Create an offer or a coupon-only post (as a draft). Needs a paid plan',
    description:
      "kind offer (default): needs 1 to 3 photos: upload each with POST /shop/catalog/uploads (kind poster) and send the keys in `images`, cover first. A draft doesn't count against the plan's live offers; publishing does. kind coupon: no photos, needs a package with coupons; then PUT /shop/offers/:id/coupon sets how many, and publishing takes a coupon slot only.",
  })
  @ApiCreatedResponse({ type: OwnerOfferDto })
  @ApiUnprocessableEntityResponse({
    description: 'OFFER_IMAGE_REQUIRED: no photo; MEDIA_INVALID: a key not uploaded for this shop',
  })
  @ApiForbiddenResponse({
    description:
      'PLAN_LIMIT_REACHED { resource: offer | coupon, limit: 0 } when the package has none',
  })
  create(@CurrentShop() shop: ShopAccessContext, @Body() body: OfferInputDto): Promise<OwnerOffer> {
    return this.offers.create(shop.shopId, body);
  }

  @Put(':id')
  @ApiOperation({
    summary: 'Edit an offer',
    description:
      'Needs 1 to 3 photos (OFFER_IMAGE_REQUIRED). Once its coupon is claimed, only the title, photos and linked items can change.',
  })
  @ApiOkResponse({ type: OwnerOfferDto })
  @ApiConflictResponse({ description: 'OFFER_LOCKED or OFFER_STATE_INVALID' })
  replace(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', id()) offerId: string,
    @Body() body: OfferInputDto,
  ): Promise<OwnerOffer> {
    return this.offers.replace(shop.shopId, offerId, body);
  }

  @Post(':id/publish')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Publish (draft or paused → active)',
    description:
      "Takes one of the package's live-offer slots (Package.maxOffers, set by the admin per package; defaults 5-post 5, Basic 10, Premium 80). Live = published and not past its end date; drafts, paused and ended offers don't count. A coupon-only post takes no offer slot: it needs its coupon on (COUPON_REQUIRED) and a coupon slot.",
  })
  @ApiUnprocessableEntityResponse({ description: 'OFFER_IMAGE_REQUIRED or COUPON_REQUIRED' })
  @ApiOkResponse({ type: OwnerOfferDto })
  @ApiForbiddenResponse({ description: 'PLAN_LIMIT_REACHED { resource: offer | coupon, limit }' })
  publish(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', id()) offerId: string,
  ): Promise<OwnerOffer> {
    return this.offers.publish(shop.shopId, offerId);
  }

  @Post(':id/pause')
  @HttpCode(200)
  @ApiOperation({ summary: 'Pause a published offer' })
  @ApiOkResponse({ type: OwnerOfferDto })
  pause(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', id()) offerId: string,
  ): Promise<OwnerOffer> {
    return this.offers.pause(shop.shopId, offerId);
  }

  @Post(':id/end')
  @HttpCode(200)
  @ApiOperation({ summary: 'End the offer for good (claimed coupons stay valid)' })
  @ApiOkResponse({ type: OwnerOfferDto })
  end(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', id()) offerId: string,
  ): Promise<OwnerOffer> {
    return this.offers.end(shop.shopId, offerId);
  }

  @Put(':id/coupon')
  @ApiOperation({
    summary: 'Switch the coupon on or change it',
    description: 'One per user. After the first claim the limit can only go up.',
  })
  @ApiOkResponse({ type: OwnerOfferDto })
  @ApiForbiddenResponse({ description: 'PLAN_LIMIT_REACHED { resource: coupon }' })
  setCoupon(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', id()) offerId: string,
    @Body() body: CouponInputDto,
  ): Promise<OwnerOffer> {
    return this.offers.setCoupon(shop.shopId, offerId, body);
  }

  @Delete(':id/coupon')
  @ApiOperation({ summary: 'Switch the coupon off (claimed coupons stay valid)' })
  @ApiOkResponse({ type: OwnerOfferDto })
  disableCoupon(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', id()) offerId: string,
  ): Promise<OwnerOffer> {
    return this.offers.disableCoupon(shop.shopId, offerId);
  }
}
