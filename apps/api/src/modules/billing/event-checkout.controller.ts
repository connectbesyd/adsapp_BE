import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type EventCheckout,
  eventCheckoutSchema,
  type EventPricing,
  eventPricingSchema,
  type MyEvent,
  myEventSchema,
  verifyEventPaymentSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { CurrentUser, Public, type RequestUser, Roles } from '../auth/decorators';
import { EventPaymentsService } from './event-payments.service';
import { InvoiceService } from './invoice.service';

class EventCheckoutDto extends createZodDto(eventCheckoutSchema) {}
class EventPricingDto extends createZodDto(eventPricingSchema) {}
class VerifyEventPaymentDto extends createZodDto(verifyEventPaymentSchema) {}
class MyEventDto extends createZodDto(myEventSchema) {}

const uuid = () => new ParseUUIDPipe();

/** What posting an event costs (U-31). No login needed. */
@ApiTags('events')
@Controller('events/pricing')
export class EventPricingController {
  constructor(private readonly payments: EventPaymentsService) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'public, max-age=60')
  @ApiOperation({ summary: 'Event post price (incl. GST) and the longest an event can run' })
  @ApiOkResponse({ type: EventPricingDto })
  pricing(): Promise<EventPricing> {
    return this.payments.pricing();
  }
}

/**
 * Paying for an event post (U-31): a Razorpay one-time order. The event goes
 * live as soon as the payment is verified; the webhook finishes it if the
 * browser never comes back.
 */
@ApiTags('events')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('events')
export class EventCheckoutController {
  constructor(
    private readonly payments: EventPaymentsService,
    private readonly invoices: InvoiceService,
  ) {}

  @Post(':id/checkout')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Start paying for a draft event',
    description:
      'Open Razorpay Checkout with `order_id = razorpayOrderId`, then send the result to POST /events/:id/checkout/verify.',
  })
  @ApiOkResponse({ type: EventCheckoutDto })
  @ApiConflictResponse({ description: 'EVENT_STATE_INVALID: already paid' })
  @ApiForbiddenResponse({
    description:
      'PHONE_NOT_VERIFIED (verify a phone by WhatsApp code first) or EVENT_POSTING_BLOCKED',
  })
  @ApiServiceUnavailableResponse({
    description: 'PAYMENTS_UNAVAILABLE: no price set yet, or online payment off',
  })
  checkout(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
  ): Promise<EventCheckout> {
    return this.payments.checkout(user.id, id);
  }

  @Post(':id/checkout/verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm the payment: the event goes live' })
  @ApiOkResponse({ type: MyEventDto })
  @ApiBadRequestResponse({ description: 'PAYMENT_INVALID: bad signature' })
  verify(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: VerifyEventPaymentDto,
  ): Promise<MyEvent> {
    return this.payments.verify(user.id, id, body);
  }

  @Get('payments/:paymentId/invoice')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @ApiOperation({ summary: 'The GST invoice of an event payment, as a printable page' })
  invoice(
    @CurrentUser() user: RequestUser,
    @Param('paymentId', uuid()) paymentId: string,
  ): Promise<string> {
    return this.invoices.htmlForPoster(user.id, paymentId);
  }
}
