import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { indiaDate, type trackEventSchema } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { z } from 'zod';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { ShopEventType } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';

type TrackEvent = z.output<typeof trackEventSchema>;

/** Valkey list the API appends to and the worker drains (`adsapp:events:buffer`). */
export const EVENT_BUFFER_KEY = 'events:buffer';

export interface ShopEventInput {
  shopId: string;
  type: ShopEventType;
  /** User id when logged in, else `d:<device id>` or `a:<hash>`. */
  actorKey: string;
  /** Offer (views, coupon clicks, claims, redemptions), item (item clicks) or order. */
  refId?: string | null;
  at?: Date;
}

/** One buffered event as stored in Valkey. */
export interface BufferedEvent {
  s: string;
  t: ShopEventType;
  a: string;
  r: string | null;
  at: string;
}

/** Browser events per IP per minute; more are dropped silently. */
const TRACK_LIMIT = { limit: 120, windowSeconds: 60 };

/**
 * Raw analytics events (PRD §12 rule 5, CLAUDE.md rule 9). Events are
 * appended to a Valkey list and written to `shop_events` in batches by the
 * worker, so recording never slows a request down or fails it. Visits count
 * once per person or device per shop per India day.
 */
@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Records a server-side event (claim, redeem, follow, order). Never throws. */
  async record(event: ShopEventInput): Promise<void> {
    try {
      const at = event.at ?? new Date();
      if (event.type === 'visit') {
        const first = await this.redis.set(
          `visit:${event.shopId}:${event.actorKey}:${indiaDate(at)}`,
          '1',
          'EX',
          2 * 86_400,
          'NX',
        );
        if (first === null) return;
      }
      const row: BufferedEvent = {
        s: event.shopId,
        t: event.type,
        a: event.actorKey,
        r: event.refId ?? null,
        at: at.toISOString(),
      };
      await this.redis.rpush(EVENT_BUFFER_KEY, JSON.stringify(row));
    } catch (error) {
      this.logger.warn(`Event ${event.type} for shop ${event.shopId} lost: ${String(error)}`);
    }
  }

  /**
   * An event from the browser (POST /events). Only for live shops, and the
   * offer or item must belong to the shop; anything else is dropped silently
   * (the endpoint always answers 204, so it can't be used to probe ids).
   */
  async track(
    input: TrackEvent,
    userId: string | undefined,
    client: { ip: string | null; userAgent: string | null },
  ): Promise<void> {
    if (client.ip) {
      const hit = await this.rateLimit.hit(
        `events:${client.ip}`,
        TRACK_LIMIT.limit,
        TRACK_LIMIT.windowSeconds,
      );
      if (!hit.allowed) return;
    }
    if (!(await this.belongs(input))) return;
    await this.record({
      shopId: input.shopId,
      type: input.type,
      actorKey: actorKey(userId, input.deviceId, client),
      refId: input.type === 'visit' ? null : (input.refId ?? null),
    });
  }

  private async belongs(input: TrackEvent): Promise<boolean> {
    const shop = await this.prisma.shop.findFirst({
      where: { id: input.shopId, status: 'live' },
      select: { id: true },
    });
    if (!shop) return false;
    if (input.type === 'visit') return true;
    const where = { id: input.refId!, shopId: input.shopId };
    const found =
      input.type === 'item_click'
        ? await this.prisma.item.findFirst({ where, select: { id: true } })
        : await this.prisma.offer.findFirst({ where, select: { id: true } });
    return found !== null;
  }
}

/** Logged in: the user id. Guest: the web app's device id, else a hash of IP and browser. */
export function actorKey(
  userId: string | undefined,
  deviceId: string | null | undefined,
  client: { ip: string | null; userAgent: string | null },
): string {
  if (userId) return userId;
  if (deviceId) return `d:${deviceId}`;
  const hash = createHash('sha256')
    .update(`${client.ip ?? ''}|${client.userAgent ?? ''}`)
    .digest('base64url')
    .slice(0, 22);
  return `a:${hash}`;
}
