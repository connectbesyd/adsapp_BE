import { Body, Controller, Delete, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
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
  appointmentSettingsSchema,
  type AppointmentSettings,
  createAppointmentQueueSchema,
  ShopPermission,
  updateAppointmentQueueSchema,
  updateAppointmentScheduleSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import {
  CurrentShop,
  CurrentUser,
  type RequestUser,
  ShopAccess,
  type ShopAccessContext,
} from '../auth/decorators';
import { AppointmentQueuesService } from './appointment-queues.service';
import { queueViewer } from './appointments.controller';

class AppointmentSettingsDto extends createZodDto(appointmentSettingsSchema) {}
class CreateAppointmentQueueDto extends createZodDto(createAppointmentQueueSchema) {}
class UpdateAppointmentQueueDto extends createZodDto(updateAppointmentQueueSchema) {}
class UpdateAppointmentScheduleDto extends createZodDto(updateAppointmentScheduleSchema) {}

const uuid = () => new ParseUUIDPipe();

/**
 * Queues (S-21): a clinic's doctors, a salon's chairs, a car wash's bays,
 * each with its own sessions and token numbers. Every answer is the whole
 * settings view (GET /shop/appointments/settings).
 */
@ApiTags('shop dashboard / appointments')
@ApiBearerAuth()
@ShopAccess(ShopPermission.HANDLE_APPOINTMENTS)
@Controller('shop/appointments/queues')
export class AppointmentQueuesController {
  constructor(private readonly queues: AppointmentQueuesService) {}

  @Post()
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Owner: add a queue (a doctor, chair or bay)',
    description: "At most the package's `maxAppointmentQueues` (`queueLimit` in the settings).",
  })
  @ApiCreatedResponse({ type: AppointmentSettingsDto })
  @ApiForbiddenResponse({
    description:
      "PLAN_LIMIT_REACHED { resource: 'appointment_queue', limit } or APPOINTMENTS_UNAVAILABLE { reason: package }",
  })
  create(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Body() body: CreateAppointmentQueueDto,
  ): Promise<AppointmentSettings> {
    return this.queues.create(queueViewer(shop, user), body);
  }

  @Patch(':id')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Owner: rename, reorder, switch a queue on or off, pick the staff who handle it',
    description:
      'A staff login on some queues sees only those; a login on no queue sees every queue. Switching off hides the queue from customers; tokens already given stay.',
  })
  @ApiOkResponse({ type: AppointmentSettingsDto })
  update(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: UpdateAppointmentQueueDto,
  ): Promise<AppointmentSettings> {
    return this.queues.update(queueViewer(shop, user), id, body);
  }

  @Put(':id/schedule')
  @ApiOperation({
    summary: 'A queue’s weekly sessions: start, end and minutes per person',
    description:
      'Owner, or staff who handle the queue. Days that already have tokens or a closed session keep their sessions (`frozenDates`).',
  })
  @ApiOkResponse({ type: AppointmentSettingsDto })
  @ApiForbiddenResponse({ description: 'APPOINTMENTS_UNAVAILABLE { reason: package }' })
  updateSchedule(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: UpdateAppointmentScheduleDto,
  ): Promise<AppointmentSettings> {
    return this.queues.updateSchedule(queueViewer(shop, user), id, body);
  }

  @Delete(':id')
  @ShopAccess(ShopPermission.MANAGE_PROFILE)
  @ApiOperation({
    summary: 'Owner: delete a queue',
    description:
      'Refused while it has upcoming tokens (close its days first, which tells the customers). Past tokens keep its name.',
  })
  @ApiOkResponse({ type: AppointmentSettingsDto })
  @ApiConflictResponse({ description: 'QUEUE_HAS_BOOKINGS { upcoming }' })
  remove(
    @CurrentShop() shop: ShopAccessContext,
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
  ): Promise<AppointmentSettings> {
    return this.queues.remove(queueViewer(shop, user), id);
  }
}
