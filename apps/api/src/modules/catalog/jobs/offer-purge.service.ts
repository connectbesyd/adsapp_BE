import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Queue } from 'bullmq';
import { SettingsService } from '../../../common/settings/settings.service';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { MediaJob, type SweepOwnerJobData } from '../../media/jobs/media-jobs';

/** Hourly on the maintenance queue. */
export const OFFER_PURGE_JOB = 'offers.purge';
/** Offers per transaction. */
export const PURGE_BATCH = 500;
/** One run stops starting new batches after this long; the next run goes on. */
export const PURGE_BUDGET_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

export interface PurgeResult {
  offers: number;
  shops: number;
}

/**
 * Deletes ended posts (decided 14 Dec 2026), to keep storage down. A post is
 * due `offerPurgeDays` (setting, default 7) after it ended — its end date
 * passed, or the owner ended it, or a manager removed it — and after its last
 * change, so an owner who re-dates an expired post in time keeps it (the same
 * rule as `offerDeletesAt`, which the owner sees). Its photos (the owner's
 * media sweep deletes the files), terms, linked items, likes and saves go; the
 * row stays with its title, dates, counts and daily stats, marked `purgedAt`
 * and `ended` (a removed one stays `removed`), so Insights keeps its numbers.
 * Coupons and claims are kept (wallets and redemption history). Rows are
 * locked with SKIP LOCKED, so an owner's edit at the same moment wins.
 */
@Injectable()
export class OfferPurgeService {
  private readonly logger = new Logger(OfferPurgeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    @InjectQueue(QueueName.MAINTENANCE) private readonly maintenance: Queue,
  ) {}

  async purge(now = new Date()): Promise<PurgeResult> {
    const { offerPurgeDays } = await this.settings.get();
    const cutoff = new Date(now.getTime() - offerPurgeDays * DAY_MS);
    const started = Date.now();
    const shops = new Set<string>();
    let offers = 0;
    for (;;) {
      const rows = await this.prisma.$transaction(async (tx) => {
        const due = await tx.$queryRaw<{ id: string; shop_id: string }[]>`
          SELECT id, shop_id FROM offers
          WHERE purged_at IS NULL AND updated_at < ${cutoff}
            AND (valid_to < ${cutoff} OR status IN ('ended', 'removed'))
          ORDER BY valid_to
          LIMIT ${PURGE_BATCH}
          FOR UPDATE SKIP LOCKED`;
        if (due.length === 0) return due;
        const ids = due.map((r) => r.id);
        const these = { offerId: { in: ids } };
        await tx.offerItem.deleteMany({ where: these });
        await tx.offerLike.deleteMany({ where: these });
        await tx.savedOffer.deleteMany({ where: these });
        const cleared = { images: [], terms: null, purgedAt: now };
        await tx.offer.updateMany({
          where: { id: { in: ids }, status: { not: 'removed' } },
          data: { ...cleared, status: 'ended' },
        });
        await tx.offer.updateMany({ where: { id: { in: ids }, status: 'removed' }, data: cleared });
        return due;
      });
      offers += rows.length;
      rows.forEach((r) => shops.add(r.shop_id));
      if (rows.length < PURGE_BATCH || Date.now() - started > PURGE_BUDGET_MS) break;
    }
    await Promise.all([...shops].map((shopId) => this.sweep(shopId)));
    if (offers > 0) this.logger.log(`Post cleanup: ${offers} ended posts of ${shops.size} shops`);
    return { offers, shops: shops.size };
  }

  /** The shop's unused photo files go with its next owner sweep (one waiting per shop). */
  private async sweep(shopId: string): Promise<void> {
    const data: SweepOwnerJobData = { folder: `shops/${shopId}/` };
    try {
      await this.maintenance.add(MediaJob.SWEEP_OWNER, data, {
        jobId: `sweep-owner__shops__${shopId}`,
        attempts: 2,
        removeOnComplete: true,
        removeOnFail: { count: 100 },
      });
    } catch (error) {
      // The weekly sweep deletes the files anyway.
      this.logger.warn(`Could not queue the sweep of shop ${shopId}: ${(error as Error).message}`);
    }
  }
}
