import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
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
  cancelOrderSchema,
  type CustomerOrder,
  type CustomerOrderPage,
  customerOrderPageSchema,
  customerOrderQuerySchema,
  customerOrderSchema,
  placeOrderSchema,
  type ShopOrder,
  type ShopOrderPage,
  shopOrderPageSchema,
  shopOrderQuerySchema,
  shopOrderSchema,
  ShopPermission,
  updateOrderStatusSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import {
  CurrentShop,
  CurrentUser,
  type RequestUser,
  Roles,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { OrdersService } from './orders.service';
import { ShopOrdersService } from './shop-orders.service';

class PlaceOrderDto extends createZodDto(placeOrderSchema) {}
class CustomerOrderDto extends createZodDto(customerOrderSchema) {}
class CustomerOrderQueryDto extends createZodDto(customerOrderQuerySchema) {}
class CustomerOrderPageDto extends createZodDto(customerOrderPageSchema) {}
class CancelOrderDto extends createZodDto(cancelOrderSchema) {}
class ShopOrderDto extends createZodDto(shopOrderSchema) {}
class ShopOrderQueryDto extends createZodDto(shopOrderQuerySchema) {}
class ShopOrderPageDto extends createZodDto(shopOrderPageSchema) {}
class UpdateOrderStatusDto extends createZodDto(updateOrderStatusSchema) {}

const uuid = () => new ParseUUIDPipe();

/** Ordering and order tracking for customers (U-16, U-17). Login needed. */
@ApiTags('orders')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller()
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post('orders')
  @ApiOperation({
    summary: 'Place a home-delivery order (cash on delivery)',
    description:
      'One shop per order. The server re-prices the cart; send `expectedTotal` to get PRICE_CHANGED instead of a different total.',
  })
  @ApiCreatedResponse({ type: CustomerOrderDto })
  @ApiConflictResponse({
    description:
      "ORDERS_UNAVAILABLE, NOT_DELIVERING_NOW, ITEM_UNAVAILABLE, PRICE_CHANGED or SHOP_ORDER_LIMIT (the shop took its package's orders for this month)",
  })
  @ApiUnprocessableEntityResponse({
    description: 'OUTSIDE_DELIVERY_AREA, BELOW_MIN_ORDER or ADDRESS_INCOMPLETE',
  })
  @ApiForbiddenResponse({
    description:
      'PHONE_NOT_VERIFIED: verify a phone by WhatsApp code first (/me/contact/otp, /me/contact/verify); OWN_SHOP_ORDER',
  })
  place(@CurrentUser() user: RequestUser, @Body() body: PlaceOrderDto): Promise<CustomerOrder> {
    return this.orders.place(user.id, body);
  }

  @Get('me/orders')
  @ApiOperation({ summary: 'My orders, newest first (active or past)' })
  @ApiOkResponse({ type: CustomerOrderPageDto })
  list(
    @CurrentUser() user: RequestUser,
    @Query() query: CustomerOrderQueryDto,
  ): Promise<CustomerOrderPage> {
    return this.orders.list(user.id, query);
  }

  @Get('me/orders/:id')
  @ApiOperation({ summary: 'Order detail with the status timeline' })
  @ApiOkResponse({ type: CustomerOrderDto })
  get(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<CustomerOrder> {
    return this.orders.get(user.id, id);
  }

  @Post('me/orders/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel, only before the shop accepts' })
  @ApiOkResponse({ type: CustomerOrderDto })
  @ApiConflictResponse({ description: 'ORDER_STATE_INVALID (already accepted)' })
  cancel(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: CancelOrderDto,
  ): Promise<CustomerOrder> {
    return this.orders.cancel(user.id, id, body);
  }
}

/** The shop's orders board (S-11, S-12). Owner and staff. */
@ApiTags('shop dashboard / orders')
@ApiBearerAuth()
@ShopAccess(ShopPermission.HANDLE_ORDERS)
@Controller('shop/orders')
export class ShopOrdersController {
  constructor(private readonly orders: ShopOrdersService) {}

  @Get()
  @ApiOperation({
    summary: 'Orders, newest first; filter by status (or active) and dates',
    description: '`counts` gives the board badges: new (placed) and all in-progress orders.',
  })
  @ApiOkResponse({ type: ShopOrderPageDto })
  list(
    @CurrentShop() shop: ShopAccessContext,
    @Query() q: ShopOrderQueryDto,
  ): Promise<ShopOrderPage> {
    return this.orders.list(shop.shopId, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Order detail: items, customer name and phone, address, timeline' })
  @ApiOkResponse({ type: ShopOrderDto })
  get(@CurrentShop() shop: ShopAccessContext, @Param('id', uuid()) id: string): Promise<ShopOrder> {
    return this.orders.get(shop.shopId, id);
  }

  @Post(':id/status')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept, reject, preparing, out for delivery, delivered or cancel',
    description:
      'Forward only (see nextStatuses). Reject and cancel need a reason for the customer.',
  })
  @ApiOkResponse({ type: ShopOrderDto })
  @ApiConflictResponse({ description: 'ORDER_STATE_INVALID { status, allowed }' })
  move(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: UpdateOrderStatusDto,
  ): Promise<ShopOrder> {
    return this.orders.move(shop.shopId, user.id, id, body);
  }
}
