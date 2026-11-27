import { Controller, Get, Header, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { BannerList, FeedPage, OfferPage, PublicShop, ShopPage } from '@adsapp/shared';
import { CurrentUser, OptionalAuth, Public, type RequestUser } from '../auth/decorators';
import {
  BannerListDto,
  BannerQueryDto,
  BrowseQueryDto,
  FeedPageDto,
  FeedQueryDto,
  OfferPageDto,
  PublicShopDto,
  ShopPageDto,
} from './browse.dto';
import { BrowseService } from './browse.service';
import { PublicShopService } from './public-shop.service';

/**
 * Guest browsing (U-04 – U-10, U-19). No login; the location in the query is
 * used for this request only. Radius: 1, 3, 5, 10, 20 or 30 km (default 5).
 */
@ApiTags('browse')
@Controller('browse')
export class BrowseController {
  constructor(
    private readonly browse: BrowseService,
    private readonly shops: PublicShopService,
  ) {}

  @Public()
  @Get('feed')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({
    summary: 'Offers and coupons near a location (U-05, U-07)',
    description:
      'Live offers of live shops, nearest first (Premium shops lead within each 1 km band), 20 per page. type=coupons: only claimable coupons; type=offers: offers without one.',
  })
  @ApiOkResponse({ type: FeedPageDto })
  feed(@Query() query: FeedQueryDto): Promise<FeedPage> {
    return this.browse.feed(query);
  }

  @Public()
  @Get('shops')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ summary: 'Live shops near a location, for the list and the map (U-06)' })
  @ApiOkResponse({ type: ShopPageDto })
  shopList(@Query() query: BrowseQueryDto): Promise<ShopPage> {
    return this.browse.shops(query);
  }

  @Public()
  @Get('banners')
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ summary: 'Area banners to show first (U-04)' })
  @ApiOkResponse({ type: BannerListDto })
  banners(@Query() query: BannerQueryDto): Promise<BannerList> {
    return this.browse.banners(query);
  }

  @OptionalAuth()
  @Get('shops/:slug')
  @ApiOperation({
    summary: 'Public shop page (U-08, U-09); shared links open it (U-19)',
    description: 'Logged in: also isFollowing and coupon.claimed.',
  })
  @ApiOkResponse({ type: PublicShopDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no live shop with this link' })
  shop(@Param('slug') slug: string, @CurrentUser() user?: RequestUser): Promise<PublicShop> {
    return this.shops.shop(slug, user?.id);
  }

  @OptionalAuth()
  @Get('offers/:id')
  @ApiOperation({ summary: 'A shared offer (U-19)' })
  @ApiOkResponse({ type: OfferPageDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the offer ended or is not live' })
  offer(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<OfferPage> {
    return this.shops.offerPage(id, user?.id);
  }
}
