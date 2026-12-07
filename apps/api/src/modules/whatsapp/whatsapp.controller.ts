import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type OtpSent,
  ShopPermission,
  type ShopWhatsapp,
  type WhatsappCheckout,
  type WhatsappHistory,
  type WhatsappPackList,
} from '@adsapp/shared';
import { CurrentShop, ShopAccess, type ShopAccessContext } from '../auth/decorators';
import {
  ShopWhatsappDto,
  UpdateShopWhatsappDto,
  VerifyWhatsappNumberDto,
  VerifyWhatsappRechargeDto,
  WhatsappCheckoutDto,
  WhatsappCodeSentDto,
  WhatsappHistoryDto,
  WhatsappHistoryQueryDto,
  WhatsappNumberDto,
  WhatsappPackListDto,
  WhatsappRechargeDto,
} from './whatsapp.dto';
import { WhatsappRechargeService } from './whatsapp-recharge.service';
import { WhatsappSettingsService } from './whatsapp-settings.service';

/**
 * WhatsApp order alerts for the owner (S-25): the alert number, the switch,
 * credits, history and buying credit packs. Owner only (staff can't see
 * billing): settings under MANAGE_PROFILE, money under MANAGE_BILLING.
 */
@ApiTags('shop dashboard / whatsapp')
@ApiBearerAuth()
@Controller('shop/whatsapp')
export class WhatsappController {
  constructor(
    private readonly settings: WhatsappSettingsService,
    private readonly recharge: WhatsappRechargeService,
  ) {}

  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @Get()
  @ApiOperation({ summary: 'Alert number, on/off, credits left and why alerts are paused' })
  @ApiOkResponse({ type: ShopWhatsappDto })
  status(@CurrentShop() shop: ShopAccessContext): Promise<ShopWhatsapp> {
    return this.settings.status(shop.shopId);
  }

  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @Put()
  @ApiOperation({ summary: 'Switch order alerts on or off' })
  @ApiOkResponse({ type: ShopWhatsappDto })
  @ApiConflictResponse({ description: 'WHATSAPP_NUMBER_NOT_VERIFIED' })
  @ApiServiceUnavailableResponse({ description: 'WHATSAPP_UNAVAILABLE' })
  update(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: UpdateShopWhatsappDto,
  ): Promise<ShopWhatsapp> {
    return this.settings.update(shop.shopId, body.enabled);
  }

  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @Post('number')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a code to the alert number on WhatsApp',
    description:
      'Then POST /shop/whatsapp/number/verify with the code. OTP limits apply, and at most 5 codes a day per shop.',
  })
  @ApiOkResponse({ type: WhatsappCodeSentDto })
  @ApiServiceUnavailableResponse({ description: 'WHATSAPP_UNAVAILABLE' })
  sendCode(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: WhatsappNumberDto,
  ): Promise<OtpSent> {
    return this.settings.sendCode(shop.shopId, body.phone);
  }

  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @Post('number/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check the code: the number gets order alerts and alerts switch on' })
  @ApiOkResponse({ type: ShopWhatsappDto })
  @ApiBadRequestResponse({ description: 'OTP_INVALID, OTP_EXPIRED, OTP_TOO_MANY_ATTEMPTS' })
  verifyNumber(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: VerifyWhatsappNumberDto,
  ): Promise<ShopWhatsapp> {
    return this.settings.verifyNumber(shop.shopId, body.phone, body.code);
  }

  @ShopAccess(ShopPermission.MANAGE_BILLING)
  @Get('history')
  @ApiOperation({ summary: 'Credit history, newest first (30 a page)' })
  @ApiOkResponse({ type: WhatsappHistoryDto })
  history(
    @CurrentShop() shop: ShopAccessContext,
    @Query() q: WhatsappHistoryQueryDto,
  ): Promise<WhatsappHistory> {
    return this.settings.history(shop.shopId, q.cursor);
  }

  @ShopAccess(ShopPermission.MANAGE_BILLING)
  @Get('packs')
  @ApiOperation({ summary: 'Credit packs on sale, with prices incl. GST' })
  @ApiOkResponse({ type: WhatsappPackListDto })
  async packs(): Promise<WhatsappPackList> {
    return { packs: await this.recharge.packs() };
  }

  @ShopAccess(ShopPermission.MANAGE_BILLING)
  @Post('recharge')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Buy a credit pack: returns what Razorpay Checkout needs',
    description:
      'Open Checkout with `order_id = razorpayOrderId`, then send its result to POST /shop/whatsapp/recharge/verify. The GST invoice is at GET /shop/billing/payments/:paymentId/invoice.',
  })
  @ApiOkResponse({ type: WhatsappCheckoutDto })
  @ApiConflictResponse({ description: 'WHATSAPP_PACK_UNAVAILABLE' })
  @ApiServiceUnavailableResponse({ description: 'PAYMENTS_UNAVAILABLE' })
  checkout(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: WhatsappRechargeDto,
  ): Promise<WhatsappCheckout> {
    return this.recharge.checkout(shop.shopId, body.pack);
  }

  @ShopAccess(ShopPermission.MANAGE_BILLING)
  @Post('recharge/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm the payment: the credits are added' })
  @ApiOkResponse({ type: ShopWhatsappDto })
  @ApiBadRequestResponse({ description: 'PAYMENT_INVALID' })
  verify(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: VerifyWhatsappRechargeDto,
  ): Promise<ShopWhatsapp> {
    return this.recharge.verify(shop.shopId, body);
  }
}
