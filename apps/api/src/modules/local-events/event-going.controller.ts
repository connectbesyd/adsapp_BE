import { Controller, Delete, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type EventGoingState, eventGoingStateSchema } from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { EventGoingService } from './event-going.service';

class EventGoingStateDto extends createZodDto(eventGoingStateSchema) {}

const uuid = () => new ParseUUIDPipe();

/**
 * "I'm going" on an event (19 Dec 2026). Customer accounts only (end users and
 * shop owners). Both calls are idempotent and answer the new state, so the
 * button and the count can be redrawn from it.
 */
@ApiTags('events')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('events')
export class EventGoingController {
  constructor(private readonly going: EventGoingService) {}

  @Put(':id/going')
  @ApiOperation({ summary: 'Mark an event as going (no-op if already)' })
  @ApiOkResponse({ type: EventGoingStateDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND: the event is not live or has ended' })
  go(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<EventGoingState> {
    return this.going.go(user.id, id);
  }

  @Delete(':id/going')
  @ApiOperation({ summary: 'Take back "I\'m going" (no-op if not marked)' })
  @ApiOkResponse({ type: EventGoingStateDto })
  notGoing(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
  ): Promise<EventGoingState> {
    return this.going.notGoing(user.id, id);
  }
}
