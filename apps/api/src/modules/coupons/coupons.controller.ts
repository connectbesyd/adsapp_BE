import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type RecentRedemptions,
  type RedeemPreview,
  type Redemption,
  ShopPermission,
  type Wallet,
  type WalletCoupon,
} from '@adsapp/shared';
import {
  CurrentShop,
  CurrentUser,
  type RequestUser,
  Roles,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { ClaimsService } from './claims.service';
import {
  RecentRedemptionsDto,
  RedeemCodeDto,
  RedeemPreviewDto,
  RedemptionDto,
  WalletCouponDto,
  WalletDto,
  WalletQueryDto,
} from './coupons.dto';
import { RedeemService } from './redeem.service';

/** Claiming coupons and the wallet (U-14, U-15). Login needed. */
@ApiTags('coupons')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller()
export class CouponsController {
  constructor(private readonly claims: ClaimsService) {}

  @Post('coupons/:couponId/claim')
  @ApiOperation({ summary: 'Get a coupon: one per person, while it lasts' })
  @ApiCreatedResponse({ type: WalletCouponDto })
  @ApiConflictResponse({
    description: 'ALREADY_CLAIMED, COUPON_SOLD_OUT or COUPON_UNAVAILABLE',
  })
  claim(
    @CurrentUser() user: RequestUser,
    @Param('couponId', new ParseUUIDPipe()) couponId: string,
  ): Promise<WalletCoupon> {
    return this.claims.claim(user.id, couponId);
  }

  @Get('me/coupons')
  @ApiOperation({ summary: 'Coupon wallet: active (default), redeemed or expired' })
  @ApiOkResponse({ type: WalletDto })
  wallet(@CurrentUser() user: RequestUser, @Query() query: WalletQueryDto): Promise<Wallet> {
    return this.claims.wallet(user.id, query.status);
  }
}

/** The Redeem space (S-13). Owner and staff. */
@ApiTags('shop dashboard / redeem')
@ApiBearerAuth()
@ShopAccess(ShopPermission.REDEEM_COUPONS)
@Controller('shop/redeem')
export class RedeemController {
  constructor(private readonly redeemer: RedeemService) {}

  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Look up a typed code or scanned QR before confirming' })
  @ApiOkResponse({ type: RedeemPreviewDto })
  @ApiNotFoundResponse({ description: 'NOT_YOUR_COUPON' })
  preview(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: RedeemCodeDto,
  ): Promise<RedeemPreview> {
    return this.redeemer.preview(shop.shopId, body.code);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: 'Redeem (one tap). A second try fails with ALREADY_REDEEMED' })
  @ApiOkResponse({ type: RedemptionDto })
  @ApiConflictResponse({ description: 'ALREADY_REDEEMED or COUPON_EXPIRED' })
  redeem(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Body() body: RedeemCodeDto,
  ): Promise<Redemption> {
    return this.redeemer.redeem(shop.shopId, user.id, body.code);
  }

  @Get('recent')
  @ApiOperation({ summary: 'The last 20 redemptions, and the count since India midnight' })
  @ApiOkResponse({ type: RecentRedemptionsDto })
  recent(@CurrentShop() shop: ShopAccessContext): Promise<RecentRedemptions> {
    return this.redeemer.recent(shop.shopId);
  }
}
