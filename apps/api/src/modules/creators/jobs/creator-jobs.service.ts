import { Inject, Injectable, Logger } from '@nestjs/common';
import { indiaDate, indiaDayStart } from '@adsapp/shared';
import type { Redis } from 'ioredis';
import { SettingsService } from '../../../common/settings/settings.service';
import { AlertService } from '../../../infra/alerts/alerts.module';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { REDIS } from '../../../infra/redis/redis.module';
import { StorageService } from '../../../infra/storage/storage.module';
import { NotifierService } from '../../notifications/notifier.service';

const DAY = 86_400_000;
/** Spike rules (CR-17): sign-ups per code per day, × the 30-day daily average, per network per day. */
export const SPIKE = {
  PER_DAY: 50,
  TIMES_AVERAGE: 5,
  MIN_FOR_AVERAGE: 10,
  PER_NETWORK: 5,
} as const;

/**
 * Creator programme housekeeping (worker):
 *  - every 15 minutes, points = credited code sign-ups of the last
 *    `pointsWindowDays` days, for every creator in one statement; then the
 *    spike checks alert the managers (bell + Discord), once per code per day:
 *    more than 50 sign-ups today, more than 5× the code's 30-day daily
 *    average, or more than 5 sign-ups today from one network (alert only,
 *    never a block: many mobile users share one address);
 *  - nightly, screenshots of decided applications are deleted
 *    `screenshotRetentionDays` after the decision, at once for deleted accounts.
 */
@Injectable()
export class CreatorJobsService {
  private readonly logger = new Logger(CreatorJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notifier: NotifierService,
    private readonly alerts: AlertService,
    private readonly storage: StorageService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async points(now = new Date()): Promise<{ updated: number; alerts: number }> {
    const { pointsWindowDays, creatorsEnabled } = await this.settings.get();
    // Programme off (the launch default): nothing to count or watch, so no
    // DB work every 15 minutes (audit OE-10). Screenshot deletion and the
    // video re-check run either way: retention and every user's videos.
    if (!creatorsEnabled) return { updated: 0, alerts: 0 };
    const since = new Date(now.getTime() - pointsWindowDays * DAY);
    const updated = await this.prisma.$executeRaw`
      UPDATE creator_profiles cp SET points = sub.n, points_counted_at = ${now}
      FROM (
        SELECT p.user_id, count(cs.id)::int AS n
        FROM creator_profiles p
        LEFT JOIN code_signups cs
          ON cs.creator_id = p.user_id AND cs.status = 'credited' AND cs.credited_at >= ${since}
        GROUP BY p.user_id
      ) sub
      WHERE sub.user_id = cp.user_id
        -- Only rows whose count changed: rewriting every creator every 15
        -- minutes is dead-row churn for nothing (audit LIM-19).
        AND cp.points IS DISTINCT FROM sub.n`;
    const alerts = await this.spikes(now);
    return { updated, alerts };
  }

  async spikes(now = new Date()): Promise<number> {
    const today = indiaDate(now);
    const start = indiaDayStart(today);
    const monthAgo = new Date(start.getTime() - 30 * DAY);
    const rows = await this.prisma.$queryRaw<
      { code_id: string; code: string; today: number; month: number; top_network: number | null }[]
    >`
      SELECT c.id AS code_id, c.code,
        count(*) FILTER (WHERE cs.created_at >= ${start})::int AS today,
        count(*) FILTER (WHERE cs.created_at >= ${monthAgo} AND cs.created_at < ${start})::int AS month,
        (SELECT max(n)::int FROM (
           SELECT count(*) AS n FROM code_signups x
           WHERE x.code_id = c.id AND x.created_at >= ${start} AND x.signup_ip IS NOT NULL
           GROUP BY x.signup_ip) per_ip) AS top_network
      FROM creator_codes c
      JOIN code_signups cs ON cs.code_id = c.id AND cs.created_at >= ${monthAgo}
      GROUP BY c.id, c.code
      HAVING count(*) FILTER (WHERE cs.created_at >= ${start}) > 0`;
    let sent = 0;
    for (const r of rows) {
      const average = r.month / 30;
      const reasons = [
        r.today > SPIKE.PER_DAY && `${r.today} sign-ups today`,
        r.today >= SPIKE.MIN_FOR_AVERAGE &&
          average > 0 &&
          r.today > SPIKE.TIMES_AVERAGE * average &&
          `${r.today} today against about ${average.toFixed(1)} a day`,
        (r.top_network ?? 0) > SPIKE.PER_NETWORK &&
          `${r.top_network} sign-ups today from one network`,
      ].filter((x): x is string => typeof x === 'string');
      if (reasons.length === 0) continue;
      // Once per code per day.
      const first = await this.redis.set(
        `creator-spike:${r.code_id}:${today}`,
        '1',
        'EX',
        2 * 86_400,
        'NX',
      );
      if (!first) continue;
      sent++;
      await this.alertManagers(
        `Creator code ${r.code}: unusual sign-ups`,
        reasons.join('; '),
        r.code_id,
      );
    }
    return sent;
  }

  async deleteScreenshots(now = new Date()): Promise<number> {
    const { screenshotRetentionDays } = await this.settings.get();
    const due = await this.prisma.creatorApplication.findMany({
      where: {
        screenshotsDeletedAt: null,
        OR: [
          {
            status: { not: 'pending' },
            reviewedAt: { lte: new Date(now.getTime() - screenshotRetentionDays * DAY) },
          },
          { user: { status: 'deleted' } },
        ],
      },
      select: { id: true, screenshots: true },
      take: 500,
    });
    let deleted = 0;
    for (const app of due) {
      try {
        for (const key of app.screenshots) await this.storage.delete(key);
        await this.prisma.creatorApplication.update({
          where: { id: app.id },
          data: { screenshots: [], screenshotsDeletedAt: now },
        });
        deleted++;
      } catch (error) {
        this.logger.warn(`Screenshots of application ${app.id} not deleted: ${String(error)}`);
      }
    }
    if (deleted > 0) this.logger.log(`Screenshots of ${deleted} applications deleted`);
    return deleted;
  }

  private async alertManagers(title: string, body: string, codeId: string): Promise<void> {
    const staff = await this.prisma.user.findMany({
      where: { role: { in: ['super_admin', 'admin', 'manager'] }, status: 'active' },
      select: { id: true },
    });
    await this.notifier.notify(
      staff.map((u) => ({
        userId: u.id,
        type: 'system' as const,
        title,
        body,
        link: `/creators/codes/${codeId}/signups`,
      })),
    );
    await this.alerts.send(`${title}: ${body}`).catch(() => undefined);
  }
}
