import { Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  markReadSchema,
  notificationPageSchema,
  type NotificationPage,
  notificationQuerySchema,
  pushTokenSchema,
  removePushTokenSchema,
  type UnreadCount,
  unreadCountSchema,
} from '@adsapp/shared';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { clientInfo } from '../../common/http/client-info';
import { CurrentUser, type RequestUser, Roles } from '../auth/decorators';
import { NotificationsService } from './notifications.service';

class NotificationQueryDto extends createZodDto(notificationQuerySchema) {}
class NotificationPageDto extends createZodDto(notificationPageSchema) {}
class UnreadCountDto extends createZodDto(unreadCountSchema) {}
class MarkReadDto extends createZodDto(markReadSchema) {}
class PushTokenDto extends createZodDto(pushTokenSchema) {}
class RemovePushTokenDto extends createZodDto(removePushTokenSchema) {}

/**
 * The bell and browser push (U-13). For every logged-in account: customers
 * (offers, orders, tickets), owners and staff (new orders), admins.
 */
@ApiTags('notifications')
@ApiBearerAuth()
@Roles('user', 'owner', 'staff', 'super_admin', 'admin', 'manager', 'support')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'Notifications, newest first, with the unread count' })
  @ApiOkResponse({ type: NotificationPageDto })
  list(
    @CurrentUser() user: RequestUser,
    @Query() query: NotificationQueryDto,
  ): Promise<NotificationPage> {
    return this.notifications.list(user.id, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Badge count for the bell' })
  @ApiOkResponse({ type: UnreadCountDto })
  async unread(@CurrentUser() user: RequestUser): Promise<UnreadCount> {
    return { unreadCount: await this.notifications.unreadCount(user.id) };
  }

  @Post('read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark some ({ ids }) or all ({ all: true }) as read' })
  @ApiOkResponse({ type: UnreadCountDto })
  async read(@CurrentUser() user: RequestUser, @Body() body: MarkReadDto): Promise<UnreadCount> {
    return { unreadCount: await this.notifications.markRead(user.id, body) };
  }

  @Post('push-tokens')
  @HttpCode(204)
  @ApiOperation({ summary: "Save this browser's FCM token (after the user allows notifications)" })
  @ApiNoContentResponse()
  addPushToken(
    @CurrentUser() user: RequestUser,
    @Body() body: PushTokenDto,
    @Req() req: Request,
  ): Promise<void> {
    return this.notifications.addPushToken(user.id, body, clientInfo(req).userAgent);
  }

  @Post('push-tokens/remove')
  @HttpCode(204)
  @ApiOperation({ summary: 'Forget a push token (logout, or push turned off)' })
  @ApiNoContentResponse()
  removePushToken(
    @CurrentUser() user: RequestUser,
    @Body() body: RemovePushTokenDto,
  ): Promise<void> {
    return this.notifications.removePushToken(user.id, body.token);
  }
}
