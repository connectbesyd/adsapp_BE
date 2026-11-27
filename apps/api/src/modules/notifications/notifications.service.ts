import { Injectable } from '@nestjs/common';
import type {
  AppNotification,
  markReadSchema,
  notificationQuerySchema,
  NotificationPage,
  pushTokenSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import type { Notification } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';

type Query = z.output<typeof notificationQuerySchema>;
type MarkRead = z.output<typeof markReadSchema>;
type PushToken = z.output<typeof pushTokenSchema>;

/**
 * The bell (U-13): the caller's notifications, newest first, and browser push
 * tokens. Ids are UUID v7 (time-ordered), so "older than the cursor" is
 * `id < cursor`.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, query: Query): Promise<NotificationPage> {
    const [rows, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where: {
          userId,
          ...(query.unreadOnly && { readAt: null }),
          ...(query.cursor && { id: { lt: query.cursor } }),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      }),
      this.unreadCount(userId),
    ]);
    const page = rows.slice(0, query.limit);
    return {
      notifications: page.map(toNotification),
      unreadCount,
      nextCursor: rows.length > query.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  unreadCount(userId: string): Promise<number> {
    return this.prisma.notification.count({ where: { userId, readAt: null } });
  }

  async markRead(userId: string, input: MarkRead): Promise<number> {
    await this.prisma.notification.updateMany({
      where: { userId, readAt: null, ...(input.ids && { id: { in: input.ids } }) },
      data: { readAt: new Date() },
    });
    return this.unreadCount(userId);
  }

  /**
   * Saves the browser's FCM token for this user. A token seen before on
   * another account (shared device, re-login) moves to this one, so pushes
   * never reach the previous user.
   */
  async addPushToken(userId: string, input: PushToken, userAgent: string | null): Promise<void> {
    await this.prisma.pushSubscription.upsert({
      where: { fcmToken: input.token },
      update: { userId, device: input.device ?? null, userAgent, lastSeen: new Date() },
      create: { userId, fcmToken: input.token, device: input.device ?? null, userAgent },
    });
  }

  /** On logout or when the user turns push off. */
  async removePushToken(userId: string, token: string): Promise<void> {
    await this.prisma.pushSubscription.deleteMany({ where: { userId, fcmToken: token } });
  }
}

function toNotification(n: Notification): AppNotification {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    link: n.link,
    shopId: n.shopId,
    offerId: n.offerId,
    orderId: n.orderId,
    read: n.readAt !== null,
    createdAt: n.createdAt.toISOString(),
  };
}
