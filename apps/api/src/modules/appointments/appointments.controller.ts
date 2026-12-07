import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  addOfflineAppointmentSchema,
  type AppointmentAvailability,
  appointmentAvailabilityQuerySchema,
  appointmentAvailabilitySchema,
  type AppointmentSettings,
  appointmentSettingsSchema,
  bookAppointmentSchema,
  cancelAppointmentSchema,
  closeAppointmentSessionSchema,
  type CustomerAppointment,
  type CustomerAppointmentPage,
  customerAppointmentPageSchema,
  customerAppointmentQuerySchema,
  customerAppointmentSchema,
  reopenAppointmentSessionSchema,
  type ShopAppointment,
  type ShopAppointmentDay,
  shopAppointmentDayQuerySchema,
  shopAppointmentDaySchema,
  shopAppointmentSchema,
  ShopPermission,
  updateAppointmentScheduleSchema,
  updateAppointmentSettingsSchema,
  updateAppointmentStatusSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import {
  CurrentShop,
  CurrentUser,
  Public,
  type RequestUser,
  Roles,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { AppointmentSettingsService } from './appointment-settings.service';
import { AppointmentsService } from './appointments.service';
import { ShopAppointmentsService } from './shop-appointments.service';
import { BrowseRateLimitGuard } from '../../common/rate-limit/browse-rate-limit.guard';

class AvailabilityQueryDto extends createZodDto(appointmentAvailabilityQuerySchema) {}
class AvailabilityDto extends createZodDto(appointmentAvailabilitySchema) {}
class BookAppointmentDto extends createZodDto(bookAppointmentSchema) {}
class CustomerAppointmentDto extends createZodDto(customerAppointmentSchema) {}
class CustomerAppointmentQueryDto extends createZodDto(customerAppointmentQuerySchema) {}
class CustomerAppointmentPageDto extends createZodDto(customerAppointmentPageSchema) {}
class CancelAppointmentDto extends createZodDto(cancelAppointmentSchema) {}
class AppointmentSettingsDto extends createZodDto(appointmentSettingsSchema) {}
class UpdateAppointmentSettingsDto extends createZodDto(updateAppointmentSettingsSchema) {}
class UpdateAppointmentScheduleDto extends createZodDto(updateAppointmentScheduleSchema) {}
class ShopAppointmentDayQueryDto extends createZodDto(shopAppointmentDayQuerySchema) {}
class ShopAppointmentDayDto extends createZodDto(shopAppointmentDaySchema) {}
class ShopAppointmentDto extends createZodDto(shopAppointmentSchema) {}
class AddOfflineAppointmentDto extends createZodDto(addOfflineAppointmentSchema) {}
class UpdateAppointmentStatusDto extends createZodDto(updateAppointmentStatusSchema) {}
class CloseAppointmentSessionDto extends createZodDto(closeAppointmentSessionSchema) {}
class ReopenAppointmentSessionDto extends createZodDto(reopenAppointmentSessionSchema) {}

const uuid = () => new ParseUUIDPipe();

/** A shop's sessions and tokens left (U-35). No login needed to look. */
@ApiTags('browse')
@Controller('browse')
@UseGuards(BrowseRateLimitGuard)
export class AppointmentAvailabilityController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Public()
  @Get('shops/:slug/appointments')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Sessions for a day with tokens left, the days that can be booked, "open till"',
    description:
      '`open` = false with `reason` (package, off, no_sessions, shop_not_live) when the shop takes no bookings. A session is open, full, closed or over.',
  })
  @ApiOkResponse({ type: AvailabilityDto })
  availability(
    @Param('slug') slug: string,
    @Query() q: AvailabilityQueryDto,
    @Req() req: Request,
  ): Promise<AppointmentAvailability> {
    return this.appointments.availability(slug, q.date, clientInfo(req).ip);
  }
}

/** Booking tokens and "My appointments" (U-35 – U-37). Login needed. */
@ApiTags('appointments')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller()
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Post('appointments')
  @ApiOperation({
    summary: 'Book a token in a session',
    description:
      'Gives the lowest free token; the answer has a time window (never the exact time). Status is confirmed, or pending when the shop approves each booking.',
  })
  @ApiCreatedResponse({ type: CustomerAppointmentDto })
  @ApiConflictResponse({
    description:
      'APPOINTMENTS_UNAVAILABLE, SESSION_FULL, SESSION_UNAVAILABLE { reason } or APPOINTMENT_LIMIT { limit, scope: day | shop }',
  })
  @ApiForbiddenResponse({ description: 'OWN_SHOP_APPOINTMENT' })
  book(
    @CurrentUser() user: RequestUser,
    @Body() body: BookAppointmentDto,
  ): Promise<CustomerAppointment> {
    return this.appointments.book(user.id, body);
  }

  @Get('me/appointments')
  @ApiOperation({ summary: 'My bookings: upcoming (soonest first) or past (newest first)' })
  @ApiOkResponse({ type: CustomerAppointmentPageDto })
  list(
    @CurrentUser() user: RequestUser,
    @Query() q: CustomerAppointmentQueryDto,
  ): Promise<CustomerAppointmentPage> {
    return this.appointments.list(user.id, q);
  }

  @Get('me/appointments/:id')
  @ApiOkResponse({ type: CustomerAppointmentDto })
  get(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
  ): Promise<CustomerAppointment> {
    return this.appointments.get(user.id, id);
  }

  @Post('me/appointments/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel, until the token’s time' })
  @ApiOkResponse({ type: CustomerAppointmentDto })
  @ApiConflictResponse({ description: 'APPOINTMENT_STATE_INVALID' })
  cancel(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: CancelAppointmentDto,
  ): Promise<CustomerAppointment> {
    return this.appointments.cancel(user.id, id, body);
  }
}

/** The token board and booking settings (S-21 – S-23). Owner and staff. */
@ApiTags('shop dashboard / appointments')
@ApiBearerAuth()
@ShopAccess(ShopPermission.HANDLE_APPOINTMENTS)
@Controller('shop/appointments')
export class ShopAppointmentsController {
  constructor(
    private readonly settings: AppointmentSettingsService,
    private readonly board: ShopAppointmentsService,
  ) {}

  @Get('settings')
  @ApiOperation({ summary: 'Booking settings, weekly sessions and whether customers can book' })
  @ApiOkResponse({ type: AppointmentSettingsDto })
  getSettings(@CurrentShop() shop: ShopAccessContext): Promise<AppointmentSettings> {
    return this.settings.get(shop.shopId);
  }

  @Put('settings')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Owner: bookings on/off, auto-approve, how far ahead customers can book',
  })
  @ApiOkResponse({ type: AppointmentSettingsDto })
  @ApiForbiddenResponse({ description: 'APPOINTMENTS_UNAVAILABLE { reason: package }' })
  updateSettings(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: UpdateAppointmentSettingsDto,
  ): Promise<AppointmentSettings> {
    return this.settings.updateSettings(shop.shopId, body);
  }

  @Put('schedule')
  @ApiOperation({
    summary: 'Weekly sessions: start, end and minutes per person',
    description:
      'Days that already have tokens or a closed session keep their sessions (`frozenDates`).',
  })
  @ApiOkResponse({ type: AppointmentSettingsDto })
  @ApiForbiddenResponse({ description: 'APPOINTMENTS_UNAVAILABLE { reason: package }' })
  updateSchedule(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: UpdateAppointmentScheduleDto,
  ): Promise<AppointmentSettings> {
    return this.settings.updateSchedule(shop.shopId, body);
  }

  @Get()
  @ApiOperation({
    summary: 'A day’s sessions with their tokens (exact times and phones)',
    description: '`pending` = bookings waiting for approval on any day (menu badge).',
  })
  @ApiOkResponse({ type: ShopAppointmentDayDto })
  day(
    @CurrentShop() shop: ShopAccessContext,
    @Query() q: ShopAppointmentDayQueryDto,
  ): Promise<ShopAppointmentDay> {
    return this.board.day(shop.shopId, q.date);
  }

  @Post()
  @ApiOperation({
    summary: 'Add a walk-in or phone booking (confirmed at once)',
    description:
      'When every token is taken the answer is SESSION_FULL { canAddExtra: true }: send `extra: true` to give E1, E2 …',
  })
  @ApiCreatedResponse({ type: ShopAppointmentDto })
  @ApiConflictResponse({ description: 'SESSION_FULL or SESSION_UNAVAILABLE { reason }' })
  addOffline(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Body() body: AddOfflineAppointmentDto,
  ): Promise<ShopAppointment> {
    return this.board.addOffline(shop.shopId, user.id, body);
  }

  @Post(':id/status')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Approve, reject, done, no-show or cancel',
    description:
      'See nextStatuses. Done and no-show once the session has started. Reject and cancel need a reason for the customer.',
  })
  @ApiOkResponse({ type: ShopAppointmentDto })
  @ApiConflictResponse({ description: 'APPOINTMENT_STATE_INVALID { status, allowed }' })
  move(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: UpdateAppointmentStatusDto,
  ): Promise<ShopAppointment> {
    return this.board.move(shop.shopId, user.id, id, body);
  }

  @Post('close')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Close a session, or the whole day (leave out sessionStart)',
    description: 'Its tokens are cancelled and the customers told the reason.',
  })
  @ApiOkResponse({ type: ShopAppointmentDayDto })
  close(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Body() body: CloseAppointmentSessionDto,
  ): Promise<ShopAppointmentDay> {
    return this.board.close(shop.shopId, user.id, body);
  }

  @Post('reopen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Open a closed session or day again (cancelled tokens stay cancelled)' })
  @ApiOkResponse({ type: ShopAppointmentDayDto })
  reopen(
    @CurrentShop() shop: ShopAccessContext,
    @Body() body: ReopenAppointmentSessionDto,
  ): Promise<ShopAppointmentDay> {
    return this.board.reopen(shop.shopId, body);
  }
}
