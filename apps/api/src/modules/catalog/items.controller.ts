import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type Item, type ItemList, ShopPermission, type UploadTicket } from '@adsapp/shared';
import { CurrentShop, ShopAccess, type ShopAccessContext } from '../auth/decorators';
import { UploadTicketDto } from '../shops/shops.dto';
import {
  CatalogUploadDto,
  ImportItemsDto,
  ImportResultDto,
  ItemDto,
  ItemInputDto,
  ItemListDto,
} from './catalog.dto';
import { ItemsService } from './items.service';

/** Store items (S-06, S-07). Owner and staff. */
@ApiTags('shop dashboard / items')
@ApiBearerAuth()
@ShopAccess(ShopPermission.MANAGE_CATALOG)
@Controller('shop')
export class ItemsController {
  constructor(private readonly items: ItemsService) {}

  @Get('items')
  @ApiOperation({
    summary: 'All items, hidden ones too; offer items first',
    description:
      'itemsEnabled is false unless the shop takes delivery orders (active Delivery add-on, delivery on): items are then read-only and hidden from customers.',
  })
  @ApiOkResponse({ type: ItemListDto })
  list(@CurrentShop() shop: ShopAccessContext): Promise<ItemList> {
    return this.items.list(shop.shopId);
  }

  @Post('items')
  @ApiOperation({
    summary: 'Add an item (shops that take orders only)',
    description:
      'ITEMS_NEED_ORDERS unless the shop takes delivery orders (active Delivery add-on, delivery on). Items are unlimited; an offer price lists the item first (S-07).',
  })
  @ApiCreatedResponse({ type: ItemDto })
  @ApiForbiddenResponse({
    description: 'ITEMS_NEED_ORDERS',
  })
  create(@CurrentShop() shop: ShopAccessContext, @Body() body: ItemInputDto): Promise<Item> {
    return this.items.create(shop.shopId, body);
  }

  @Put('items/:id')
  @ApiOperation({ summary: 'Replace an item (edit, hide with isHidden, in stock on/off)' })
  @ApiOkResponse({ type: ItemDto })
  replace(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ItemInputDto,
  ): Promise<Item> {
    return this.items.replace(shop.shopId, id, body);
  }

  @Post('items/import')
  @ApiOperation({
    summary: 'Bulk add items (CSV parsed in the browser), up to 200 rows; all or nothing',
  })
  @ApiCreatedResponse({ type: ImportResultDto })
  import(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ImportItemsDto,
  ): Promise<{ created: number }> {
    return this.items.import(shop.shopId, body);
  }

  @Post('catalog/uploads')
  @ApiOperation({
    summary: 'Pre-signed URL for an item photo or an offer photo (kind poster, 1 to 3 per offer)',
    description: 'PUT the file there with the headers, then save the key on the item or offer.',
  })
  @ApiCreatedResponse({ type: UploadTicketDto })
  upload(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: CatalogUploadDto,
  ): Promise<UploadTicket> {
    return this.items.createUpload(shop.shopId, body);
  }
}
