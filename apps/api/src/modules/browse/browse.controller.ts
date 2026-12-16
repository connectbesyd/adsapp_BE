import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  BannerList,
  EventFeedPage,
  EventPage,
  FeedPage,
  OfferPage,
  PublicItemPage,
  PublicShop,
  ShopPage,
} from '@adsapp/shared';
import type { Response } from 'express';
import { CurrentUser, OptionalAuth, Public, type RequestUser } from '../auth/decorators';
import {
  BannerListDto,
  BannerQueryDto,
  BrowseQueryDto,
  EventFeedPageDto,
  EventFeedQueryDto,
  EventPageDto,
  FeedPageDto,
  FeedQueryDto,
  OfferPageDto,
  PublicItemPageDto,
  PublicItemPageQueryDto,
  PublicShopDto,
  ShopPageDto,
} from './browse.dto';
import { BrowseService } from './browse.service';
import { EventsBrowseService } from './events-browse.service';
import { PublicShopService } from './public-shop.service';
import { BrowseRateLimitGuard } from '../../common/rate-limit/browse-rate-limit.guard';

/**
 * Guest browsing (U-04 – U-10, U-19). No login; the location in the query is
 * used for this request only. Radius: 1, 3, 5, 10, 20 or 30 km (default 5).
 */
@ApiTags('browse')
@Controller('browse')
@UseGuards(BrowseRateLimitGuard)
export class BrowseController {
  constructor(
    private readonly browse: BrowseService,
    private readonly shops: PublicShopService,
    private readonly events: EventsBrowseService,
  ) {}

  @OptionalAuth()
  @Get('feed')
  @ApiOperation({
    summary: 'Offers and coupons near a location (U-05, U-07, U-34)',
    description:
      'Live offers of live shops, 20 per page. sort=popular (default): highest score first — likes, nearness and freshness, ×1.5 for Premium shops (PRD §10 Feed ranking); sort=distance: nearest first (Premium shops lead within each 1 km band); sort=newest. type=coupons: only claimable coupons; type=offers: offers without one. Logged in: `liked` per card (null for guests).',
  })
  @ApiOkResponse({ type: FeedPageDto })
  feed(
    @Query() query: FeedQueryDto,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: RequestUser,
  ): Promise<FeedPage> {
    // Guests all get the same page; a logged-in page carries `liked`, so no shared caching.
    res.setHeader('Cache-Control', user ? 'private, no-store' : 'public, max-age=60');
    return this.browse.feed(query, user?.id);
  }

  @OptionalAuth()
  @Get('events')
  @ApiOperation({
    summary: 'Local events near a location (U-30)',
    description:
      'Live events that have not ended, 20 per page. sort=popular (default): likes, nearness and freshness (no Premium boost); sort=distance; sort=newest. Logged in: `liked` per card.',
  })
  @ApiOkResponse({ type: EventFeedPageDto })
  eventFeed(
    @Query() query: EventFeedQueryDto,
    @Res({ passthrough: true }) res: Response,
    @CurrentUser() user?: RequestUser,
  ): Promise<EventFeedPage> {
    res.setHeader('Cache-Control', user ? 'private, no-store' : 'public, max-age=60');
    return this.events.feed(query, user?.id);
  }

  @OptionalAuth()
  @Get('events/:id')
  @ApiOperation({ summary: 'A shared event (U-19, U-30)' })
  @ApiOkResponse({ type: EventPageDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the event ended or is not live' })
  event(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() user?: RequestUser,
  ): Promise<EventPage> {
    return this.events.page(id, user?.id);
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
    description:
      "Logged in: also isFollowing and coupon.claimed. `:slug` may also be the shop's id: the shop's QR code holds `/s/<shop id>`.",
  })
  @ApiOkResponse({ type: PublicShopDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no live shop with this link' })
  shop(@Param('slug') slug: string, @CurrentUser() user?: RequestUser): Promise<PublicShop> {
    return this.shops.shop(slug, user?.id);
  }

  @Public()
  @Get('shops/:slug/items')
  @ApiOperation({
    summary: "More of a shop's items, 50 a page (U-09, LIM-15)",
    description:
      "The shop page carries page 1 (itemsHasMore says if there is more). Visible items, offer items first; empty when the shop does not take orders. `:slug` may also be the shop's id.",
  })
  @ApiOkResponse({ type: PublicItemPageDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: no live shop with this link' })
  items(
    @Param('slug') slug: string,
    @Query() query: PublicItemPageQueryDto,
  ): Promise<PublicItemPage> {
    return this.shops.items(slug, query.page);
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
