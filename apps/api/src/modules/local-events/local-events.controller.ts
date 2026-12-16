import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  eventInputSchema,
  eventUploadSchema,
  type Media,
  type MyEvent,
  type MyEventList,
  myEventListSchema,
  myEventSchema,
  type UploadTicket,
  uploadTicketSchema,
} from '@adsapp/shared';
import { createZodDto } from 'nestjs-zod';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { MediaDto, UploadConfirmDto } from '../shops/shops.dto';
import { LocalEventsService } from './local-events.service';

class EventInputDto extends createZodDto(eventInputSchema) {}
class EventUploadDto extends createZodDto(eventUploadSchema) {}
class MyEventDto extends createZodDto(myEventSchema) {}
class MyEventListDto extends createZodDto(myEventListSchema) {}
class UploadTicketDto extends createZodDto(uploadTicketSchema) {}

const uuid = () => new ParseUUIDPipe();

/**
 * Posting local events (U-31, U-32). End users and shop owners only (never
 * staff or admins). A new event is a draft until it is paid for
 * (POST /events/:id/checkout).
 */
@ApiTags('events')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('events')
export class LocalEventsController {
  constructor(private readonly events: LocalEventsService) {}

  @Post('uploads')
  @ApiOperation({
    summary: 'Pre-signed URL for one event photo',
    description: 'PUT the file there, then send the key to POST /events/uploads/confirm.',
  })
  @ApiCreatedResponse({ type: UploadTicketDto })
  @ApiForbiddenResponse({
    description:
      'PHONE_NOT_VERIFIED (verify a phone by WhatsApp code first) or EVENT_POSTING_BLOCKED',
  })
  upload(@CurrentUser() user: RequestUser, @Body() body: EventUploadDto): Promise<UploadTicket> {
    return this.events.upload(user.id, body);
  }

  @Post('uploads/confirm')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Check and prepare an uploaded event photo',
    description: 'After the PUT. Send the returned key in `images` (1 to 3, cover first).',
  })
  @ApiOkResponse({ type: MediaDto })
  @ApiUnprocessableEntityResponse({ description: 'MEDIA_INVALID { field, reason }' })
  @ApiServiceUnavailableResponse({ description: 'MEDIA_NOT_READY: try again' })
  confirmUpload(@CurrentUser() user: RequestUser, @Body() body: UploadConfirmDto): Promise<Media> {
    return this.events.confirmUpload(user.id, body.key);
  }

  @Post()
  @ApiOperation({
    summary: 'Start an event (saved as a draft until paid)',
    description:
      'The place can be anywhere in India (OUTSIDE_SERVICE_AREA otherwise); the event must end within the admin limit (default 30 days). Only you see a draft.',
  })
  @ApiCreatedResponse({ type: MyEventDto })
  @ApiForbiddenResponse({
    description:
      'PHONE_NOT_VERIFIED (verify a phone by WhatsApp code first) or EVENT_POSTING_BLOCKED',
  })
  @ApiUnprocessableEntityResponse({
    description: 'EVENT_IMAGE_REQUIRED, EVENT_DATES_INVALID, OUTSIDE_SERVICE_AREA or MEDIA_INVALID',
  })
  create(@CurrentUser() user: RequestUser, @Body() body: EventInputDto): Promise<MyEvent> {
    return this.events.create(user, body);
  }

  @Get('mine')
  @ApiOperation({ summary: 'My events (U-32), newest first' })
  @ApiOkResponse({ type: MyEventListDto })
  mine(@CurrentUser() user: RequestUser): Promise<MyEventList> {
    return this.events.mine(user.id);
  }

  @Get('mine/:id')
  @ApiOperation({ summary: 'One of my events' })
  @ApiOkResponse({ type: MyEventDto })
  one(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<MyEvent> {
    return this.events.get(user.id, id);
  }

  @Put(':id')
  @ApiOperation({
    summary: 'Edit an event',
    description:
      'A draft can change anything. Once paid, only the title, description and photos can change.',
  })
  @ApiOkResponse({ type: MyEventDto })
  @ApiConflictResponse({ description: 'EVENT_LOCKED { fields } or EVENT_STATE_INVALID' })
  replace(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: EventInputDto,
  ): Promise<MyEvent> {
    return this.events.replace(user, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete an event (no refund)' })
  @ApiNoContentResponse()
  async remove(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<void> {
    await this.events.remove(user.id, id);
  }
}
