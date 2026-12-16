import { Controller, Delete, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type SavedOfferPage,
  savedOfferPageSchema,
  savedPageQuerySchema,
  type SavedShopPage,
  savedShopPageSchema,
  type SaveState,
  saveStateSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { SavesService } from './saves.service';

class SaveStateDto extends createZodDto(saveStateSchema) {}
class SavedPageQueryDto extends createZodDto(savedPageQuerySchema) {}
class SavedOfferPageDto extends createZodDto(savedOfferPageSchema) {}
class SavedShopPageDto extends createZodDto(savedShopPageSchema) {}

const uuid = () => new ParseUUIDPipe();

/**
 * Save offers and shops to a private list (U-39). Customer accounts only (end
 * users and shop owners; never staff or admins). Save and remove are
 * idempotent and answer `{ saved }`.
 */
@ApiTags('saves')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller()
export class SavesController {
  constructor(private readonly saves: SavesService) {}

  @Put('offers/:id/save')
  @ApiOperation({ summary: 'Save an offer (no-op if already saved)' })
  @ApiOkResponse({ type: SaveStateDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the offer is not live' })
  @ApiConflictResponse({ description: 'SAVE_LIMIT_REACHED { kind, limit }' })
  saveOffer(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) offerId: string,
  ): Promise<SaveState> {
    return this.saves.saveOffer(user.id, offerId);
  }

  @Delete('offers/:id/save')
  @ApiOperation({ summary: 'Remove a saved offer (no-op if not saved)' })
  @ApiOkResponse({ type: SaveStateDto })
  unsaveOffer(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) offerId: string,
  ): Promise<SaveState> {
    return this.saves.unsaveOffer(user.id, offerId);
  }

  @Put('shops/:shopId/save')
  @ApiOperation({ summary: 'Save a shop (no-op if already saved)' })
  @ApiOkResponse({ type: SaveStateDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the shop is not live' })
  @ApiConflictResponse({ description: 'SAVE_LIMIT_REACHED { kind, limit }' })
  saveShop(
    @CurrentUser() user: RequestUser,
    @Param('shopId', uuid()) shopId: string,
  ): Promise<SaveState> {
    return this.saves.saveShop(user.id, shopId);
  }

  @Delete('shops/:shopId/save')
  @ApiOperation({ summary: 'Remove a saved shop (no-op if not saved)' })
  @ApiOkResponse({ type: SaveStateDto })
  unsaveShop(
    @CurrentUser() user: RequestUser,
    @Param('shopId', uuid()) shopId: string,
  ): Promise<SaveState> {
    return this.saves.unsaveShop(user.id, shopId);
  }

  @Get('me/saved/offers')
  @ApiOperation({ summary: 'Saved offers, newest save first, 20 a page (U-39)' })
  @ApiOkResponse({ type: SavedOfferPageDto })
  savedOffers(
    @CurrentUser() user: RequestUser,
    @Query() query: SavedPageQueryDto,
  ): Promise<SavedOfferPage> {
    return this.saves.offers(user.id, query.page);
  }

  @Get('me/saved/shops')
  @ApiOperation({ summary: 'Saved shops, newest save first, 20 a page (U-39)' })
  @ApiOkResponse({ type: SavedShopPageDto })
  savedShops(
    @CurrentUser() user: RequestUser,
    @Query() query: SavedPageQueryDto,
  ): Promise<SavedShopPage> {
    return this.saves.shops(user.id, query.page);
  }
}
