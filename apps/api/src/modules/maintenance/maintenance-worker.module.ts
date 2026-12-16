import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { OFFER_PURGE_JOB, OfferPurgeService } from '../catalog/jobs/offer-purge.service';
import { MediaJob, type SweepOwnerJobData } from '../media/jobs/media-jobs';
import { MediaSweepService } from '../media/jobs/media-sweep.service';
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
/** Rows per delete statement, so each stays far inside the statement timeout (LIM-11). */
export const DELETE_BATCH = 10_000;

/** Deletes in batches until a batch comes back short; returns how many went. */
export async function deleteInBatches(
  find: (take: number) => Promise<{ id: string | bigint }[]>,
  remove: (ids: (string | bigint)[]) => Promise<{ count: number }>,
): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await find(DELETE_BATCH);
    if (rows.length === 0) return total;
    total += (await remove(rows.map((r) => r.id))).count;
    if (rows.length < DELETE_BATCH) return total;
  }
}

export interface CleanupResult {
  activityLogs: number;
  sessions: number;
  notifications: number;
}

/**
 * Daily housekeeping at 03:00 India time: activity-log entries older than a
 * year, refresh sessions that expired over a week ago, and read bell
 * notifications older than 90 days. Deleted 10,000 rows at a time (LIM-11).
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(private readonly prisma: PrismaService) {}

  async cleanup(now = new Date()): Promise<CleanupResult> {
    const logCutoff = new Date(now.getTime() - ACTIVITY_LOG_DAYS * DAY);
    const sessionCutoff = new Date(now.getTime() - SESSION_DAYS * DAY);
    const notificationCutoff = new Date(now.getTime() - READ_NOTIFICATION_DAYS * DAY);
    const db = this.prisma;
    const logs = await deleteInBatches(
      (take) =>
        db.activityLog.findMany({
          where: { createdAt: { lt: logCutoff } },
          select: { id: true },
          take,
        }),
      (ids) => db.activityLog.deleteMany({ where: { id: { in: ids as bigint[] } } }),
    );
    const sessions = await deleteInBatches(
      (take) =>
        db.session.findMany({
          where: { expiresAt: { lt: sessionCutoff } },
          select: { id: true },
          take,
        }),
      (ids) => db.session.deleteMany({ where: { id: { in: ids as string[] } } }),
    );
    const notifications = await deleteInBatches(
      (take) =>
        db.notification.findMany({
          where: { readAt: { not: null }, createdAt: { lt: notificationCutoff } },
          select: { id: true },
          take,
        }),
      (ids) => db.notification.deleteMany({ where: { id: { in: ids as string[] } } }),
    );
    this.logger.log(
      `Cleanup: ${logs} activity-log entries, ${sessions} sessions, ${notifications} read notifications deleted`,
    );
    return { activityLogs: logs, sessions, notifications };
  }
}

@Processor(QueueName.MAINTENANCE)
export class MaintenanceProcessor extends WorkerHost {
  constructor(
    private readonly maintenance: MaintenanceService,
    private readonly places: PlacesRebuildService,
    private readonly media: MediaSweepService,
    private readonly offers: OfferPurgeService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === CLEANUP) return this.maintenance.cleanup();
    if (job.name === PLACES_REBUILD) return this.places.rebuild();
    if (job.name === MediaJob.SWEEP) return this.media.sweep();
    if (job.name === OFFER_PURGE_JOB) return this.offers.purge();
    if (job.name === MediaJob.SWEEP_OWNER)
      return this.media.sweepOwner((job.data as SweepOwnerJobData).folder);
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
    // Weekly: unused photo files (LIM-10). Replaced photos go sooner, by the
    // owner sweep queued when images are saved (MediaService.assertImages).
    await this.queue.upsertJobScheduler(
      'media-sweep',
      { pattern: '30 4 * * 0', tz: 'Asia/Kolkata' },
      {
        name: MediaJob.SWEEP,
        opts: { attempts: 1, removeOnComplete: { count: 10 }, removeOnFail: { count: 10 } },
      },
    );
    // Hourly: ended posts' photos and details, offerPurgeDays after they ended.
    await this.queue.upsertJobScheduler(
      'offers-purge',
      { pattern: '40 * * * *', tz: 'Asia/Kolkata' },
      {
        name: OFFER_PURGE_JOB,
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

/** Housekeeping jobs, places, ended-post cleanup and the photo sweeps; worker only. */
@Module({
  imports: [BullModule.registerQueue({ name: QueueName.MAINTENANCE })],
  providers: [
    MaintenanceService,
    MaintenanceProcessor,
    MaintenanceSchedules,
    PlacesRebuildService,
    MediaSweepService,
    OfferPurgeService,
  ],
})
export class MaintenanceWorkerModule {}
