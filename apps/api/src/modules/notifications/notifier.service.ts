import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { type NotificationType, QueueName } from '@adsapp/shared';
import type { Queue } from 'bullmq';
import { PrismaService } from '../../infra/prisma/prisma.service';
import {
  FANOUT_BATCH,
  NotificationJob,
  type NotifyFollowersJobData,
  type PushJobData,
} from './notification-jobs';

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  /** Path in the web app the notification opens. */
  link?: string | null;
  shopId?: string | null;
  offerId?: string | null;
  orderId?: string | null;
  appointmentId?: string | null;
}

/**
 * Sends notifications: a row in each user's bell (U-13) now, and a browser
 * push in the background (worker, FCM). Never throws: a lost notification
 * must not fail the order, payment or moderation action that caused it.
 * Call it after the transaction that made the change has committed.
 */
@Injectable()
export class NotifierService {
  private readonly logger = new Logger(NotifierService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QueueName.NOTIFICATIONS) private readonly queue: Queue,
  ) {}

  async notify(items: NotifyInput[], options: { push?: boolean } = {}): Promise<void> {
    if (items.length === 0) return;
    try {
      await this.prisma.notification.createMany({
        data: items.map((n) => ({
          userId: n.userId,
          type: n.type,
          title: n.title,
          body: n.body,
          link: n.link ?? null,
          shopId: n.shopId ?? null,
          offerId: n.offerId ?? null,
          orderId: n.orderId ?? null,
          appointmentId: n.appointmentId ?? null,
        })),
      });
      if (options.push !== false) await this.push(items);
    } catch (error) {
      this.logger.warn(`Notifications not sent (${items[0]?.type}): ${String(error)}`);
    }
  }

  /** Push only (the bell rows already exist), grouped by identical message. */
  async push(
    items: Omit<NotifyInput, 'shopId' | 'offerId' | 'orderId' | 'appointmentId'>[],
  ): Promise<void> {
    const groups = new Map<string, PushJobData>();
    for (const n of items) {
      const key = JSON.stringify([n.type, n.title, n.body, n.link ?? null]);
      const group = groups.get(key) ?? {
        userIds: [],
        title: n.title,
        body: n.body,
        link: n.link ?? null,
        type: n.type,
      };
      group.userIds.push(n.userId);
      groups.set(key, group);
    }
    const jobs = [...groups.values()].flatMap((g) =>
      chunk([...new Set(g.userIds)], FANOUT_BATCH).map((userIds) => ({
        name: NotificationJob.PUSH,
        data: { ...g, userIds },
        // Push is best effort: a retry would buzz the devices that already got it.
        opts: { attempts: 1 },
      })),
    );
    if (jobs.length > 0) await this.queue.addBulk(jobs);
  }

  /**
   * Followers hear about an offer (or a coupon added later) once (S-10). The
   * worker checks again when it runs: still live, plan allows it, daily cap.
   * An offer that starts later is announced when it starts.
   */
  async announceOffer(
    offerId: string,
    kind: NotifyFollowersJobData['kind'],
    startsAt?: Date,
  ): Promise<void> {
    const delay = startsAt ? Math.max(0, startsAt.getTime() - Date.now()) : 0;
    try {
      await this.queue.add(
        NotificationJob.NOTIFY_FOLLOWERS,
        { offerId, kind } satisfies NotifyFollowersJobData,
        { delay },
      );
    } catch (error) {
      this.logger.warn(`Follower notification for offer ${offerId} not queued: ${String(error)}`);
    }
  }
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
