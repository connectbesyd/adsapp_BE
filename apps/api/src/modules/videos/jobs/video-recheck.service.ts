import { Injectable, Logger } from '@nestjs/common';
import type { VideoStatus } from '../../../generated/prisma/client';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { YoutubeClient } from '../youtube.client';

/** Videos read per batch, and asked about at once. */
const BATCH = 500;
const PARALLEL = 5;
const DAY = 86_400_000;
/** One run stops after this long; the next hourly run goes on from there. */
export const RUN_BUDGET_MS = 45 * 60_000;

export interface RecheckResult {
  checked: number;
  unavailable: number;
  back: number;
  /** True when the run stopped before every due video was checked. */
  stoppedEarly: boolean;
}

/**
 * Hourly (worker): asks YouTube again about every live or unavailable video
 * not checked in the last day. One YouTube no longer serves (deleted, private,
 * embedding off) becomes `unavailable`; one that comes back is live again.
 * A failed request leaves the video as it was, for the next run.
 *
 * It goes on batch after batch until no video is due (audit LIM-14: it used to
 * check only 500 a day), stops after RUN_BUDGET_MS so runs never overlap, and
 * stops at once when YouTube answers nothing in a whole batch.
 */
@Injectable()
export class VideoRecheckService {
  private readonly logger = new Logger(VideoRecheckService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly youtube: YoutubeClient,
  ) {}

  /** A short pause between batches, to stay gentle with YouTube (0 in tests). */
  pauseMs = 1_000;

  async run(now = new Date(), budgetMs = RUN_BUDGET_MS): Promise<RecheckResult> {
    const started = Date.now();
    const result: RecheckResult = { checked: 0, unavailable: 0, back: 0, stoppedEarly: false };
    // Videos this run could not stamp (YouTube error, or a manager acted meanwhile):
    // left out of the next batches so the loop always moves on.
    const skipped: string[] = [];
    for (;;) {
      const due = await this.prisma.creatorVideo.findMany({
        where: {
          status: { in: ['live', 'unavailable'] },
          OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - DAY) } }],
          ...(skipped.length > 0 && { id: { notIn: skipped } }),
        },
        orderBy: { checkedAt: { sort: 'asc', nulls: 'first' } },
        select: { id: true, externalId: true, status: true },
        take: BATCH,
      });
      if (due.length === 0) break;
      const answered = await this.batch(due, now, result, skipped);
      if (answered === 0) {
        this.logger.warn('YouTube answered none of a batch of videos; stopping until the next run');
        result.stoppedEarly = true;
        break;
      }
      if (due.length < BATCH) break;
      if (Date.now() - started >= budgetMs) {
        result.stoppedEarly = true;
        break;
      }
      if (this.pauseMs > 0) await new Promise((r) => setTimeout(r, this.pauseMs));
    }
    if (result.unavailable + result.back > 0 || result.stoppedEarly) {
      this.logger.log(
        `Videos re-checked: ${result.checked} (${result.unavailable} unavailable, ${result.back} back)` +
          (result.stoppedEarly ? '; more are due' : ''),
      );
    }
    return result;
  }

  /** Checks one batch; returns how many YouTube answered. */
  private async batch(
    due: { id: string; externalId: string; status: VideoStatus }[],
    now: Date,
    result: RecheckResult,
    skipped: string[],
  ): Promise<number> {
    let answered = 0;
    for (let i = 0; i < due.length; i += PARALLEL) {
      await Promise.all(
        due.slice(i, i + PARALLEL).map(async (v) => {
          const found = await this.youtube.lookup(v.externalId);
          if (found === 'error') {
            skipped.push(v.id);
            return;
          }
          answered++;
          const next: VideoStatus = found === 'unavailable' ? 'unavailable' : 'live';
          // Conditional: a manager's hide or remove meanwhile wins.
          const { count } = await this.prisma.creatorVideo.updateMany({
            where: { id: v.id, status: v.status },
            data: {
              status: next,
              checkedAt: now,
              ...(next === 'unavailable' && {
                statusReason: 'YouTube no longer shows this video.',
              }),
              ...(next === 'live' && v.status === 'unavailable' && { statusReason: null }),
            },
          });
          if (count === 0) {
            skipped.push(v.id);
            return;
          }
          result.checked++;
          if (next !== v.status) {
            if (next === 'live') result.back++;
            else result.unavailable++;
          }
        }),
      );
    }
    return answered;
  }
}
