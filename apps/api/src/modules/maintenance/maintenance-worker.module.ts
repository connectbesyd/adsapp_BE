import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { PlacesRebuildService } from '../places/places-rebuild.service';

const CLEANUP = 'maintenance.cleanup';
/** Places (pincodes with live shops) and the shops' pincode flags, every hour. */
const PLACES_REBUILD = 'places.rebuild';
const DAY = 86_400_000;
/** Activity log is kept 1 year (A-16, PRD §11 Audit). */
const ACTIVITY_LOG_DAYS = 366;
/**
 * Refresh sessions are deleted a week after they expire. Revoked ones are kept
 * until then too, so reusing an old rotated token is still caught (and ends
 * its whole family) for as long as the token could have been valid.
 */
const SESSION_DAYS = 7;
/** Read bell notifications are deleted 90 days after they were sent; unread ones are kept. */
const READ_NOTIFICATION_DAYS = 90;

export interface CleanupResult {
  activityLogs: number;
  sessions: number;
  notifications: number;
}

/**
 * Daily housekeeping at 03:00 India time: activity-log entries older than a
 * year, refresh sessions that expired over a week ago, and read bell
 * notifications older than 90 days.
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(private readonly prisma: PrismaService) {}

  async cleanup(now = new Date()): Promise<CleanupResult> {
    const logCutoff = new Date(now.getTime() - ACTIVITY_LOG_DAYS * DAY);
    const sessionCutoff = new Date(now.getTime() - SESSION_DAYS * DAY);
    const notificationCutoff = new Date(now.getTime() - READ_NOTIFICATION_DAYS * DAY);
    const logs = await this.prisma.activityLog.deleteMany({
      where: { createdAt: { lt: logCutoff } },
    });
    const sessions = await this.prisma.session.deleteMany({
      where: { expiresAt: { lt: sessionCutoff } },
    });
    const notifications = await this.prisma.notification.deleteMany({
      where: { readAt: { not: null }, createdAt: { lt: notificationCutoff } },
    });
    this.logger.log(
      `Cleanup: ${logs.count} activity-log entries, ${sessions.count} sessions, ${notifications.count} read notifications deleted`,
    );
    return {
      activityLogs: logs.count,
      sessions: sessions.count,
      notifications: notifications.count,
    };
  }
}

@Processor(QueueName.MAINTENANCE)
export class MaintenanceProcessor extends WorkerHost {
  constructor(
    private readonly maintenance: MaintenanceService,
    private readonly places: PlacesRebuildService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === CLEANUP) return this.maintenance.cleanup();
    if (job.name === PLACES_REBUILD) return this.places.rebuild();
    throw new Error(`Unknown job ${job.name} on queue ${QueueName.MAINTENANCE}`);
  }
}

@Injectable()
export class MaintenanceSchedules implements OnApplicationBootstrap {
  constructor(@InjectQueue(QueueName.MAINTENANCE) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'maintenance-cleanup',
      { pattern: '0 3 * * *', tz: 'Asia/Kolkata' },
      { name: CLEANUP, opts: { removeOnComplete: { count: 30 }, removeOnFail: { count: 30 } } },
    );
    await this.queue.upsertJobScheduler(
      'places-rebuild',
      { pattern: '20 * * * *', tz: 'Asia/Kolkata' },
      {
        name: PLACES_REBUILD,
        opts: { removeOnComplete: { count: 24 }, removeOnFail: { count: 24 } },
      },
    );
    // Once at start too, so a fresh deploy (or a new pincode import) has places at once.
    await this.queue.add(
      PLACES_REBUILD,
      {},
      { removeOnComplete: true, removeOnFail: { count: 24 } },
    );
  }
}

/** Housekeeping jobs; worker only. */
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.MAINTENANCE })],
  providers: [MaintenanceService, MaintenanceProcessor, MaintenanceSchedules, PlacesRebuildService],
})
export class MaintenanceWorkerModule {}
