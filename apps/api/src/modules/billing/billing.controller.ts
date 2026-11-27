import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiExcludeEndpoint,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type BillingOverview,
  type Checkout,
  type PlanList,
  ShopPermission,
  type ShopPaymentList,
} from '@adsapp/shared';
import type { Request } from 'express';
import { CurrentShop, Public, ShopAccess, type ShopAccessContext } from '../auth/decorators';
import {
  BillingOverviewDto,
  CheckoutDto,
  PlanListDto,
  ShopPaymentListDto,
  SubscribeDto,
  VerifyPaymentDto,
} from './billing.dto';
import { InvoiceService } from './invoice.service';
import { PlansService } from './plans.service';
import { RazorpayWebhookService } from './razorpay-webhook.service';
import { SubscriptionsService } from './subscriptions.service';

/** Plan & billing for the shop owner (S-04). Staff can't see billing (S-18). */
@ApiTags('shop dashboard / billing')
@ApiBearerAuth()
@ShopAccess(ShopPermission.MANAGE_BILLING)
@Controller('shop/billing')
export class BillingController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly invoices: InvoiceService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Current plan, subscription, Delivery add-on and limits used' })
  @ApiOkResponse({ type: BillingOverviewDto })
  overview(@CurrentShop() shop: ShopAccessContext): Promise<BillingOverview> {
    return this.subscriptions.overview(shop.shopId);
  }

  @Post('subscribe')
  @ApiOperation({
    summary: 'Buy or switch to Basic or Premium: returns what Razorpay Checkout needs',
    description:
      'Open Checkout with `razorpaySubscriptionId` and `keyId`, then send its result to POST /shop/billing/verify. A switch takes effect when paid; the old plan ends then.',
  })
  @ApiCreatedResponse({ type: CheckoutDto })
  @ApiConflictResponse({ description: 'ALREADY_SUBSCRIBED or PLAN_UNAVAILABLE' })
  @ApiServiceUnavailableResponse({ description: 'PAYMENTS_UNAVAILABLE (Razorpay not set up yet)' })
  subscribe(@CurrentShop() shop: ShopAccessContext, @Body() body: SubscribeDto): Promise<Checkout> {
    return this.subscriptions.subscribe(shop.shopId, body.plan);
  }

  @Post('delivery-addon')
  @ApiOperation({ summary: 'Buy the Delivery add-on (monthly; any plan, Free included)' })
  @ApiCreatedResponse({ type: CheckoutDto })
  @ApiConflictResponse({ description: 'ALREADY_SUBSCRIBED or PLAN_UNAVAILABLE' })
  subscribeAddon(@CurrentShop() shop: ShopAccessContext): Promise<Checkout> {
    return this.subscriptions.subscribeAddon(shop.shopId);
  }

  @Post('verify')
  @HttpCode(200)
  @ApiOperation({ summary: "Confirm Razorpay Checkout's payment; the plan or add-on starts now" })
  @ApiOkResponse({ type: BillingOverviewDto })
  @ApiBadRequestResponse({ description: 'PAYMENT_INVALID (signature mismatch)' })
  verify(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: VerifyPaymentDto,
  ): Promise<BillingOverview> {
    return this.subscriptions.verify(shop.shopId, body);
  }

  @Post('cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Stop renewing the plan (and the add-on); it runs to the end of the paid month',
  })
  @ApiOkResponse({ type: BillingOverviewDto })
  @ApiConflictResponse({ description: 'NO_SUBSCRIPTION' })
  cancel(@CurrentShop() shop: ShopAccessContext): Promise<BillingOverview> {
    return this.subscriptions.cancel(shop.shopId, 'plan');
  }

  @Post('delivery-addon/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stop renewing the Delivery add-on' })
  @ApiOkResponse({ type: BillingOverviewDto })
  cancelAddon(@CurrentShop() shop: ShopAccessContext): Promise<BillingOverview> {
    return this.subscriptions.cancel(shop.shopId, 'delivery_addon');
  }

  @Get('payments')
  @ApiOperation({ summary: 'Payments with their GST invoice numbers, newest first' })
  @ApiOkResponse({ type: ShopPaymentListDto })
  async payments(@CurrentShop() shop: ShopAccessContext): Promise<ShopPaymentList> {
    return { payments: await this.subscriptions.payments(shop.shopId) };
  }

  @Get('payments/:id/invoice')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @ApiOperation({ summary: 'The GST invoice as a printable HTML page' })
  invoice(
    @CurrentShop() shop: ShopAccessContext,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<string> {
    return this.invoices.html(shop.shopId, id);
  }
}

/** Public plan list for the upgrade screen (A-09). */
@ApiTags('billing')
@Controller('plans')
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Plans with prices (excl. and incl. GST), limits and the add-on price' })
  @ApiOkResponse({ type: PlanListDto })
  list(): Promise<PlanList> {
    return this.plans.publicList();
  }
}

/** Razorpay calls this (PRD §13.3); signature-checked, processed once per event. */
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: RazorpayWebhookService) {}

  @Public()
  @Post('razorpay')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async razorpay(@Req() req: RawBodyRequest<Request>): Promise<{ ok: true }> {
    await this.webhooks.handle(
      req.rawBody,
      req.get('x-razorpay-signature'),
      req.get('x-razorpay-event-id'),
    );
    return { ok: true };
  }
}
