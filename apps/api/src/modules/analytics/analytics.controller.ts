import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  insightsQuerySchema,
  type OfferInsights,
  offerInsightsSchema,
  type OfferStatsList,
  offerStatsListSchema,
  type ShopInsights,
  shopInsightsSchema,
  ShopPermission,
  trackEventSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import {
  CurrentShop,
  CurrentUser,
  OptionalAuth,
  type RequestUser,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { EventsService } from './events.service';
import { InsightsService } from './insights.service';

class TrackEventDto extends createZodDto(trackEventSchema) {}
class InsightsQueryDto extends createZodDto(insightsQuerySchema) {}
class ShopInsightsDto extends createZodDto(shopInsightsSchema) {}
class OfferStatsListDto extends createZodDto(offerStatsListSchema) {}
class OfferInsightsDto extends createZodDto(offerInsightsSchema) {}

/**
 * Views and taps from the browser (S-14). No login needed. Its own path:
 * `/events` belongs to local events (U-30), and two handlers on one route
 * meant every tracking call went to the wrong one (audit TEST-1).
 */
@ApiTags('analytics')
@Controller('track')
export class EventsController {
  constructor(private readonly events: EventsService) {}

  @OptionalAuth()
  @Post()
  @HttpCode(204)
  @ApiOperation({
    summary: 'Record a shop visit, offer view, coupon tap or item tap',
    description:
      'Send after the page or card is shown (not from server rendering). Guests send a `deviceId` kept in local storage. Always 204: invalid or excess events are dropped.',
  })
  @ApiNoContentResponse()
  track(
    @Body() body: TrackEventDto,
    @Req() req: Request,
    @CurrentUser() user?: RequestUser,
  ): Promise<void> {
    return this.events.track(body, user?.id, clientInfo(req));
  }
}

/** Insights charts for the owner (S-14, S-15). Staff can't see insights (S-18). */
@ApiTags('shop dashboard / insights')
@ApiBearerAuth()
@ShopAccess(ShopPermission.VIEW_INSIGHTS)
@Controller('shop/insights')
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Get()
  @ApiOperation({
    summary: 'Daily charts: followers, visitors, coupon clicks, item clicks, buyers…',
    description:
      'range = 7, 30 or 90 days (India time). Each metric has the daily series, the total and the change vs the period before. On Free only followers and visitors; the others are null.',
  })
  @ApiOkResponse({ type: ShopInsightsDto })
  shop(
    @CurrentShop() shop: ShopAccessContext,
    @Query() q: InsightsQueryDto,
  ): Promise<ShopInsights> {
    return this.insights.shop(shop.shopId, q.range);
  }

  @Get('offers')
  @ApiOperation({ summary: 'Per-offer totals: views, coupon clicks, claims, redemptions, orders' })
  @ApiOkResponse({ type: OfferStatsListDto })
  offers(
    @CurrentShop() shop: ShopAccessContext,
    @Query() q: InsightsQueryDto,
  ): Promise<OfferStatsList> {
    return this.insights.offers(shop.shopId, q.range);
  }

  @Get('offers/:id')
  @ApiOperation({ summary: "One offer's daily charts" })
  @ApiOkResponse({ type: OfferInsightsDto })
  offer(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: InsightsQueryDto,
  ): Promise<OfferInsights> {
    return this.insights.offer(shop.shopId, id, q.range);
  }
}
