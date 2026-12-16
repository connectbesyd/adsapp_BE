import { Inject, Injectable, Logger } from '@nestjs/common';
import { addDaysToDate, indiaClock, indiaDate, indiaDayStart } from '@adsapp/shared';
import type Redis from 'ioredis';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { REDIS } from '../../../infra/redis/redis.module';

/**
 * After the worker was down, how many days back the rollup catches up. Kept
 * small so one run stays short.
 */
export const CATCH_UP_DAYS = 7;

/**
 * A finished day is recounted until this long after India midnight (late
 * events still in the buffer land by then), then marked closed and left alone.
 */
export const CLOSE_AFTER_MINUTES = 30;

/** Main Valkey: the last India day counted for good ("YYYY-MM-DD"). */
export const CLOSED_KEY = 'analytics:rollup:closed';

/**
 * Fills the daily totals the insights charts read (S-14, S-15), every 15
 * minutes, on its own queue (`rollup`) so it never holds up the event flush
 * (audit LIM-7). Each run recounts **today** only; a finished day is recounted
 * by the runs in the first half hour after India midnight and then closed
 * (`CLOSED_KEY`), not 96 times a day. If the worker was down, it catches up
 * from the day after the last closed day, at most 7 days back, so the charts
 * get no holes. Each day is recounted from scratch, so repeating is safe.
 *
 * Only shops and offers with something to count that day get a row (LIM-13):
 * the charts treat a missing day as 0 (`metric` in insights.service.ts). A row
 * already written that day is recounted too, so an unlike can bring it back to
 * 0. A row is rewritten only when a number changed.
 *
 * Per shop and day: new followers, total followers, unique visitors,
 * coupon and item clicks (from events); likes (from offer_likes: likes made
 * that day and still standing), claims, redemptions, orders and buyers (from
 * the like, claim and order tables, which are exact). Buyers = different customers
 * with a delivered order or a redeemed coupon that day.
 *
 * Per offer and day: views and coupon clicks (events), likes, claims
 * and redemptions (its coupon), orders containing an item linked to the offer.
 */
@Injectable()
export class RollupService {
  private readonly logger = new Logger(RollupService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async run(now = new Date()): Promise<{ days: string[]; closed: string | null }> {
    const today = indiaDate(now);
    const yesterday = addDaysToDate(today, -1);
    const days = await this.daysToCount(today);
    for (const date of days) {
      await this.shopDay(date);
      await this.offerDay(date);
    }
    let closed: string | null = null;
    if (days.includes(yesterday) && indiaClock(now).minutes >= CLOSE_AFTER_MINUTES) {
      await this.redis.set(CLOSED_KEY, yesterday);
      closed = yesterday;
    }
    this.logger.debug(`Rolled up ${days.join(', ')}`);
    return { days, closed };
  }

  /**
   * Today, plus every day after the last closed one (yesterday after
   * midnight; more after an outage), but never more than CATCH_UP_DAYS back.
   * Without the marker (new Valkey), the last day with totals may be half
   * counted and the day before it may have missed late events, so both are
   * recounted.
   */
  private async daysToCount(today: string): Promise<string[]> {
    let closed = await this.redis.get(CLOSED_KEY);
    if (!closed) {
      const [row] = await this.prisma.$queryRaw<{ last: string | null }[]>`
        SELECT to_char(max(date), 'YYYY-MM-DD') AS last FROM shop_daily_stats`;
      closed = row?.last ? addDaysToDate(row.last, -2) : addDaysToDate(today, -2);
    }
    let from = addDaysToDate(closed, 1);
    const earliest = addDaysToDate(today, -CATCH_UP_DAYS);
    if (from < earliest) {
      this.logger.warn(
        `Totals closed through ${closed}; catching up from ${earliest} only (${CATCH_UP_DAYS} days)`,
      );
      from = earliest;
    }
    if (from > today) from = today;
    const days: string[] = [];
    for (let d = from; d <= today; d = addDaysToDate(d, 1)) days.push(d);
    return days;
  }

  private async shopDay(date: string): Promise<void> {
    const start = indiaDayStart(date);
    const end = indiaDayStart(addDaysToDate(date, 1));
    await this.prisma.$executeRaw`
      WITH ev AS (
        SELECT shop_id,
               COUNT(DISTINCT actor_key) FILTER (WHERE type = 'visit') AS visitors,
               COUNT(*) FILTER (WHERE type = 'coupon_click') AS coupon_clicks,
               COUNT(*) FILTER (WHERE type = 'item_click') AS item_clicks
        FROM shop_events WHERE created_at >= ${start} AND created_at < ${end}
        GROUP BY shop_id
      ),
      fol AS (
        SELECT shop_id, COUNT(*) AS n FROM follows
        WHERE created_at >= ${start} AND created_at < ${end} GROUP BY shop_id
      ),
      lk AS (
        SELECT o.shop_id, COUNT(*) AS n FROM offer_likes l JOIN offers o ON o.id = l.offer_id
        WHERE l.created_at >= ${start} AND l.created_at < ${end} GROUP BY o.shop_id
      ),
      later_fol AS (
        SELECT shop_id, COUNT(*) AS n FROM follows WHERE created_at >= ${end} GROUP BY shop_id
      ),
      cl AS (
        SELECT shop_id, COUNT(*) AS n FROM coupon_claims
        WHERE created_at >= ${start} AND created_at < ${end} GROUP BY shop_id
      ),
      rd AS (
        SELECT shop_id, COUNT(*) AS n FROM coupon_claims
        WHERE redeemed_at >= ${start} AND redeemed_at < ${end} GROUP BY shop_id
      ),
      ord AS (
        SELECT shop_id, COUNT(*) AS n FROM orders
        WHERE created_at >= ${start} AND created_at < ${end} GROUP BY shop_id
      ),
      buy AS (
        SELECT shop_id, COUNT(DISTINCT user_id) AS n FROM (
          SELECT shop_id, user_id FROM coupon_claims
          WHERE redeemed_at >= ${start} AND redeemed_at < ${end}
          UNION
          SELECT o.shop_id, o.user_id FROM orders o
          JOIN order_status_events e ON e.order_id = o.id AND e.status = 'delivered'
          WHERE e.created_at >= ${start} AND e.created_at < ${end}
        ) b GROUP BY shop_id
      ),
      touched AS (
        SELECT shop_id FROM ev UNION SELECT shop_id FROM fol UNION SELECT shop_id FROM lk
        UNION SELECT shop_id FROM cl UNION SELECT shop_id FROM rd UNION SELECT shop_id FROM ord
        UNION SELECT shop_id FROM buy
        UNION SELECT shop_id FROM shop_daily_stats WHERE date = ${date}::date
      )
      INSERT INTO shop_daily_stats AS d (shop_id, date, new_followers, followers_total, visitors,
        likes, coupon_clicks, item_clicks, claims, redemptions, orders, buyers)
      SELECT s.id, ${date}::date,
             COALESCE(fol.n, 0), GREATEST(s.follower_count - COALESCE(later_fol.n, 0), 0),
             COALESCE(ev.visitors, 0), COALESCE(lk.n, 0),
             COALESCE(ev.coupon_clicks, 0), COALESCE(ev.item_clicks, 0),
             COALESCE(cl.n, 0), COALESCE(rd.n, 0), COALESCE(ord.n, 0), COALESCE(buy.n, 0)
      FROM touched t
      JOIN shops s ON s.id = t.shop_id
      LEFT JOIN ev ON ev.shop_id = s.id
      LEFT JOIN fol ON fol.shop_id = s.id
      LEFT JOIN lk ON lk.shop_id = s.id
      LEFT JOIN later_fol ON later_fol.shop_id = s.id
      LEFT JOIN cl ON cl.shop_id = s.id
      LEFT JOIN rd ON rd.shop_id = s.id
      LEFT JOIN ord ON ord.shop_id = s.id
      LEFT JOIN buy ON buy.shop_id = s.id
      WHERE s.status <> 'setting_up' AND s.created_at < ${end}
      ON CONFLICT (shop_id, date) DO UPDATE SET
        new_followers = EXCLUDED.new_followers, followers_total = EXCLUDED.followers_total,
        visitors = EXCLUDED.visitors, likes = EXCLUDED.likes, coupon_clicks = EXCLUDED.coupon_clicks,
        item_clicks = EXCLUDED.item_clicks, claims = EXCLUDED.claims,
        redemptions = EXCLUDED.redemptions, orders = EXCLUDED.orders, buyers = EXCLUDED.buyers
      WHERE (d.new_followers, d.followers_total, d.visitors, d.likes, d.coupon_clicks,
             d.item_clicks, d.claims, d.redemptions, d.orders, d.buyers)
        IS DISTINCT FROM (EXCLUDED.new_followers, EXCLUDED.followers_total, EXCLUDED.visitors,
             EXCLUDED.likes, EXCLUDED.coupon_clicks, EXCLUDED.item_clicks, EXCLUDED.claims,
             EXCLUDED.redemptions, EXCLUDED.orders, EXCLUDED.buyers)`;
  }

  private async offerDay(date: string): Promise<void> {
    const start = indiaDayStart(date);
    const end = indiaDayStart(addDaysToDate(date, 1));
    await this.prisma.$executeRaw`
      WITH ev AS (
        SELECT ref_id AS offer_id,
               COUNT(*) FILTER (WHERE type = 'offer_view') AS views,
               COUNT(*) FILTER (WHERE type = 'coupon_click') AS coupon_clicks
        FROM shop_events
        WHERE created_at >= ${start} AND created_at < ${end}
          AND type IN ('offer_view', 'coupon_click') AND ref_id IS NOT NULL
        GROUP BY ref_id
      ),
      lk AS (
        SELECT offer_id, COUNT(*) AS n FROM offer_likes
        WHERE created_at >= ${start} AND created_at < ${end} GROUP BY offer_id
      ),
      cl AS (
        SELECT c.offer_id, COUNT(*) AS n FROM coupon_claims cc JOIN coupons c ON c.id = cc.coupon_id
        WHERE cc.created_at >= ${start} AND cc.created_at < ${end} GROUP BY c.offer_id
      ),
      rd AS (
        SELECT c.offer_id, COUNT(*) AS n FROM coupon_claims cc JOIN coupons c ON c.id = cc.coupon_id
        WHERE cc.redeemed_at >= ${start} AND cc.redeemed_at < ${end} GROUP BY c.offer_id
      ),
      ord AS (
        SELECT oi.offer_id, COUNT(DISTINCT o.id) AS n FROM orders o
        JOIN order_items i ON i.order_id = o.id
        JOIN offer_items oi ON oi.item_id = i.item_id
        WHERE o.created_at >= ${start} AND o.created_at < ${end} GROUP BY oi.offer_id
      ),
      touched AS (
        SELECT offer_id FROM ev UNION SELECT offer_id FROM lk UNION SELECT offer_id FROM cl
        UNION SELECT offer_id FROM rd UNION SELECT offer_id FROM ord
        UNION SELECT offer_id FROM offer_daily_stats WHERE date = ${date}::date
      )
      INSERT INTO offer_daily_stats AS d (offer_id, date, views, likes, coupon_clicks, claims,
        redemptions, orders)
      SELECT t.offer_id, ${date}::date, COALESCE(ev.views, 0), COALESCE(lk.n, 0),
             COALESCE(ev.coupon_clicks, 0),
             COALESCE(cl.n, 0), COALESCE(rd.n, 0), COALESCE(ord.n, 0)
      FROM touched t
      JOIN offers o ON o.id = t.offer_id
      LEFT JOIN ev ON ev.offer_id = t.offer_id
      LEFT JOIN lk ON lk.offer_id = t.offer_id
      LEFT JOIN cl ON cl.offer_id = t.offer_id
      LEFT JOIN rd ON rd.offer_id = t.offer_id
      LEFT JOIN ord ON ord.offer_id = t.offer_id
      ON CONFLICT (offer_id, date) DO UPDATE SET
        views = EXCLUDED.views, likes = EXCLUDED.likes,
        coupon_clicks = EXCLUDED.coupon_clicks, claims = EXCLUDED.claims,
        redemptions = EXCLUDED.redemptions, orders = EXCLUDED.orders
      WHERE (d.views, d.likes, d.coupon_clicks, d.claims, d.redemptions, d.orders)
        IS DISTINCT FROM (EXCLUDED.views, EXCLUDED.likes, EXCLUDED.coupon_clicks,
             EXCLUDED.claims, EXCLUDED.redemptions, EXCLUDED.orders)`;
  }
}
