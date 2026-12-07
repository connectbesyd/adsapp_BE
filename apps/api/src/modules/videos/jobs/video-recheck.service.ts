import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { YoutubeClient } from '../youtube.client';

/** Videos checked per run, and at once. */
const BATCH = 500;
const PARALLEL = 5;
const DAY = 86_400_000;

/**
 * Daily (worker): asks YouTube again about every live or unavailable video
 * not checked in the last day. One YouTube no longer serves (deleted, private,
 * embedding off) becomes `unavailable`; one that comes back is live again.
 * A failed request leaves the video as it was, for the next run.
 */
@Injectable()
export class VideoRecheckService {
  private readonly logger = new Logger(VideoRecheckService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly youtube: YoutubeClient,
  ) {}

  async run(now = new Date()): Promise<{ checked: number; unavailable: number; back: number }> {
    const due = await this.prisma.creatorVideo.findMany({
      where: {
        status: { in: ['live', 'unavailable'] },
        OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - DAY) } }],
      },
      orderBy: { checkedAt: { sort: 'asc', nulls: 'first' } },
      select: { id: true, externalId: true, status: true },
      take: BATCH,
    });
    let unavailable = 0;
    let back = 0;
    for (let i = 0; i < due.length; i += PARALLEL) {
      await Promise.all(
        due.slice(i, i + PARALLEL).map(async (v) => {
          const found = await this.youtube.lookup(v.externalId);
          if (found === 'error') return;
          const next = found === 'unavailable' ? 'unavailable' : 'live';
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
          if (count === 1 && next !== v.status) {
            if (next === 'live') back++;
            else unavailable++;
          }
        }),
      );
    }
    if (unavailable + back > 0) {
      this.logger.log(`Videos re-checked: ${unavailable} unavailable, ${back} back`);
    }
    return { checked: due.length, unavailable, back };
  }
}
