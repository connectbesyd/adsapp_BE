import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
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
  type EventModerationQueue,
  eventModerationQueueSchema,
  type EventModerationResult,
  eventModerationResolveSchema,
  eventModerationResultSchema,
  moderationQueueQuerySchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { EventModerationService } from './event-moderation.service';

class QueueQueryDto extends createZodDto(moderationQueueQuerySchema) {}
class EventQueueDto extends createZodDto(eventModerationQueueSchema) {}
class EventResolveDto extends createZodDto(eventModerationResolveSchema) {}
class EventResultDto extends createZodDto(eventModerationResultSchema) {}

/**
 * Event moderation (A-11b). Reports never hide an event; managers and above
 * pause, restore or remove it after checking. Support can only ask for a
 * pause or removal (approval request).
 */
@ApiTags('admin / moderation')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager', 'support')
@Controller('admin/moderation/events')
export class EventModerationController {
  constructor(private readonly events: EventModerationService) {}

  @Get()
  @ApiOperation({
    summary: 'Reported events: most reports first (view=handled: recently resolved)',
  })
  @ApiOkResponse({ type: EventQueueDto })
  queue(@Query() q: QueueQueryDto): Promise<EventModerationQueue> {
    return this.events.queue(q);
  }

  @Post(':eventId/resolve')
  @ApiOperation({
    summary: 'Dismiss, pause, restore or remove an event',
    description:
      'Settles the event’s open reports (or `reportIds`); works without reports too. The note goes to the poster; reporters are told the outcome. blockPoster (with pause or remove) stops the poster posting events. No refund. Support: pause or remove only, as an approval request.',
  })
  @ApiCreatedResponse({ type: EventResultDto })
  @ApiConflictResponse({
    description: 'EVENT_STATE_INVALID: e.g. restoring an event that is not paused',
  })
  @ApiForbiddenResponse({ description: 'FORBIDDEN: support asked for dismiss or restore' })
  resolve(
    @CurrentUser() actor: RequestUser,
    @Param('eventId', new ParseUUIDPipe()) eventId: string,
    @Body() body: EventResolveDto,
    @Req() req: Request,
  ): Promise<EventModerationResult> {
    return this.events.resolve(actor, eventId, body, clientInfo(req).ip);
  }
}
