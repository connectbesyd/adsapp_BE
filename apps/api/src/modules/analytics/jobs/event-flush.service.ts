import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { REDIS } from '../../../infra/redis/redis.module';
import { type BufferedEvent, EVENT_BUFFER_KEY } from '../events.service';

const BATCH = 1000;
/**
 * How long one run keeps taking batches; the rest waits for the next run
 * (every 10 seconds). A time budget instead of a batch count, so a busy day
 * isn't capped at a fixed number of events a second.
 */
export const FLUSH_BUDGET_MS = 8_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES = new Set([
  'visit',
  'offer_view',
  'coupon_click',
  'item_click',
  'follow',
  'claim',
  'redeem',
  'order',
]);

/**
 * Moves buffered events from Valkey into `shop_events` in batches (rule 9).
 * Events of shops deleted meanwhile are dropped. If the database insert
 * fails, the batch goes back on the list and the job fails, to retry.
 */
@Injectable()
export class EventFlushService {
  private readonly logger = new Logger(EventFlushService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async flush(now: () => number = Date.now): Promise<number> {
    let written = 0;
    const deadline = now() + FLUSH_BUDGET_MS;
    let drained = false;
    while (now() < deadline) {
      const raw = await this.redis.lpop(EVENT_BUFFER_KEY, BATCH);
      if (!raw || raw.length === 0) {
        drained = true;
        break;
      }
      const events = raw.map(parse).filter((e): e is BufferedEvent => e !== null);
      try {
        written += await this.insert(events);
      } catch (error) {
        await this.redis.rpush(EVENT_BUFFER_KEY, ...raw);
        throw error;
      }
      if (raw.length < BATCH) {
        drained = true;
        break;
      }
    }
    if (written > 0) this.logger.debug(`${written} events written`);
    if (!drained) {
      const left = await this.redis.llen(EVENT_BUFFER_KEY);
      if (left > 0) this.logger.warn(`${left} events still waiting after this run`);
    }
    return written;
  }

  private async insert(events: BufferedEvent[]): Promise<number> {
    if (events.length === 0) return 0;
    return this.prisma.$executeRaw`
      INSERT INTO shop_events (shop_id, actor_key, type, ref_id, created_at)
      SELECT e.shop_id, e.actor_key, e.type::shop_event_type, e.ref_id, e.created_at
      FROM unnest(
        ${events.map((e) => e.s)}::uuid[],
        ${events.map((e) => e.a)}::text[],
        ${events.map((e) => e.t)}::text[],
        ${events.map((e) => e.r)}::uuid[],
        ${events.map((e) => e.at)}::timestamptz[]
      ) AS e(shop_id, actor_key, type, ref_id, created_at)
      WHERE EXISTS (SELECT 1 FROM shops s WHERE s.id = e.shop_id)`;
  }
}

function parse(raw: string): BufferedEvent | null {
  try {
    const e = JSON.parse(raw) as Partial<BufferedEvent>;
    if (typeof e.s !== 'string' || !UUID.test(e.s)) return null;
    if (typeof e.t !== 'string' || !TYPES.has(e.t)) return null;
    if (typeof e.a !== 'string' || e.a.length === 0 || e.a.length > 100) return null;
    if (e.r != null && (typeof e.r !== 'string' || !UUID.test(e.r))) return null;
    if (typeof e.at !== 'string' || Number.isNaN(Date.parse(e.at))) return null;
    return { s: e.s, t: e.t, a: e.a, r: e.r ?? null, at: e.at };
  } catch {
    return null;
  }
}
