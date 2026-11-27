import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  type AdminTicket,
  type AdminTicketPage,
  adminTicketPageSchema,
  adminTicketQuerySchema,
  adminTicketReplySchema,
  adminTicketSchema,
  adminTicketUpdateSchema,
  createTicketSchema,
  type Ticket,
  type TicketList,
  ticketListSchema,
  ticketMessageInputSchema,
  ticketSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { TicketsService } from './tickets.service';

class CreateTicketDto extends createZodDto(createTicketSchema) {}
class TicketDto extends createZodDto(ticketSchema) {}
class TicketListDto extends createZodDto(ticketListSchema) {}
class TicketMessageDto extends createZodDto(ticketMessageInputSchema) {}
class AdminTicketQueryDto extends createZodDto(adminTicketQuerySchema) {}
class AdminTicketPageDto extends createZodDto(adminTicketPageSchema) {}
class AdminTicketDto extends createZodDto(adminTicketSchema) {}
class AdminTicketReplyDto extends createZodDto(adminTicketReplySchema) {}
class AdminTicketUpdateDto extends createZodDto(adminTicketUpdateSchema) {}

const uuid = () => new ParseUUIDPipe();

/** Help: raise a ticket and read replies (S-16). Customers and shop owners. */
@ApiTags('support')
@ApiBearerAuth()
@Roles('user', 'owner')
@Controller('tickets')
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Post()
  @ApiOperation({ summary: 'Raise a ticket (an owner’s is linked to their shop)' })
  @ApiCreatedResponse({ type: TicketDto })
  create(@CurrentUser() user: RequestUser, @Body() body: CreateTicketDto): Promise<Ticket> {
    return this.tickets.create(user, body);
  }

  @Get()
  @ApiOperation({ summary: 'My tickets, most recently updated first' })
  @ApiOkResponse({ type: TicketListDto })
  mine(@CurrentUser() user: RequestUser): Promise<TicketList> {
    return this.tickets.mine(user.id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'A ticket with its messages' })
  @ApiOkResponse({ type: TicketDto })
  get(@CurrentUser() user: RequestUser, @Param('id', uuid()) id: string): Promise<Ticket> {
    return this.tickets.getMine(user.id, id);
  }

  @Post(':id/messages')
  @ApiOperation({ summary: 'Add a message (re-opens a resolved ticket)' })
  @ApiCreatedResponse({ type: TicketDto })
  reply(
    @CurrentUser() user: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: TicketMessageDto,
  ): Promise<Ticket> {
    return this.tickets.replyMine(user.id, id, body.body);
  }
}

/** Support tickets in the admin panel (A-14). Every admin role. */
@ApiTags('admin / tickets')
@ApiBearerAuth()
@Roles('super_admin', 'admin', 'manager', 'support')
@Controller('admin/tickets')
export class AdminTicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Get()
  @ApiOperation({ summary: 'Tickets by status and assignee (me, unassigned or an admin id)' })
  @ApiOkResponse({ type: AdminTicketPageDto })
  list(
    @CurrentUser() actor: RequestUser,
    @Query() q: AdminTicketQueryDto,
  ): Promise<AdminTicketPage> {
    return this.tickets.list(actor, q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'A ticket with every message, internal notes included' })
  @ApiOkResponse({ type: AdminTicketDto })
  get(@Param('id', uuid()) id: string): Promise<AdminTicket> {
    return this.tickets.get(id);
  }

  @Post(':id/messages')
  @ApiOperation({ summary: 'Reply to the customer, or add an internal note (internal: true)' })
  @ApiCreatedResponse({ type: AdminTicketDto })
  reply(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminTicketReplyDto,
  ): Promise<AdminTicket> {
    return this.tickets.reply(actor, id, body);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change status (open, in progress, resolved) or assignee' })
  @ApiOkResponse({ type: AdminTicketDto })
  update(
    @CurrentUser() actor: RequestUser,
    @Param('id', uuid()) id: string,
    @Body() body: AdminTicketUpdateDto,
    @Req() req: Request,
  ): Promise<AdminTicket> {
    return this.tickets.update(actor, id, body, clientInfo(req).ip);
  }
}
