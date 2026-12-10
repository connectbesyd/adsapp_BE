import { WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import type { Job, Worker } from 'bullmq';
import type Redis from 'ioredis';
import { AlertService } from '../alerts/alerts.module';
import { REDIS } from '../redis/redis.module';

/** Main Valkey: failed runs in a row of one scheduled job (shared by every worker copy). */
export const failStreakKey = (queue: string, scheduler: string) =>
  `jobs:fail-streak:${queue}:${scheduler}`;
/** Alert on the 2nd failed run in a row, then again every this many while it keeps failing. */
export const ALERT_AT = 2;
export const REPEAT_EVERY = 20;
const STREAK_TTL_SECONDS = 7 * 86_400;

/**
 * Scheduled jobs (rollup, flush, cleanup, expiry, re-checks …) used to fail
 * with only a log line (audit LIM-11). This counts failed runs in a row of
 * every scheduled job and sends a Discord alert (`AlertService`) on the 2nd,
 * then every 20th, and once more when it works again. A run counts as failed
 * only after its last try. One-off jobs (an image, a push batch) are left to
 * their own handling. Worker only.
 */
@Injectable()
export class JobFailureAlerts implements OnApplicationBootstrap {
  private readonly logger = new Logger(JobFailureAlerts.name);

  constructor(
    private readonly discovery: DiscoveryService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly alerts: AlertService,
  ) {}

  onApplicationBootstrap(): void {
    for (const wrapper of this.discovery.getProviders()) {
      const host: unknown = wrapper.instance;
      if (!(host instanceof WorkerHost)) continue;
      const worker: Worker = host.worker as Worker;
      worker.on('failed', (job: Job | undefined, error: Error) => {
        void this.failed(worker.name, job, error).catch((e: unknown) =>
          this.logger.warn(`Could not count a failed job: ${(e as Error).message}`),
        );
      });
      worker.on('completed', (job: Job) => {
        void this.completed(worker.name, job).catch((e: unknown) =>
          this.logger.warn(`Could not clear a failed-job count: ${(e as Error).message}`),
        );
      });
    }
  }

  async failed(queue: string, job: Job | undefined, error: Error): Promise<void> {
    const scheduler = job?.repeatJobKey;
    // Not scheduled, or BullMQ will try it again.
    if (!job || !scheduler || typeof job.finishedOn !== 'number') return;
    const key = failStreakKey(queue, scheduler);
    const streak = await this.redis.incr(key);
    await this.redis.expire(key, STREAK_TTL_SECONDS);
    this.logger.error(`${queue}/${job.name} failed (${streak} in a row): ${error.message}`);
    if (streak === ALERT_AT || (streak > ALERT_AT && streak % REPEAT_EVERY === 0)) {
      await this.alerts.send(
        `Scheduled job ${queue}/${job.name} failed ${streak} times in a row: ${error.message}`,
      );
    }
  }

  async completed(queue: string, job: Job | undefined): Promise<void> {
    const scheduler = job?.repeatJobKey;
    if (!job || !scheduler) return;
    const before = Number(await this.redis.getdel(failStreakKey(queue, scheduler)));
    if (before >= ALERT_AT) {
      await this.alerts.send(
        `Scheduled job ${queue}/${job.name} works again after ${before} failed runs`,
      );
    }
  }
}
