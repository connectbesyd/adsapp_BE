import { HttpStatus, Injectable } from '@nestjs/common';
import {
  addDaysToDate,
  ErrorCode,
  indiaDate,
  type InsightMetric,
  type OfferInsights,
  type OfferStatsList,
  type ShopInsights,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { shopPackage } from '../billing/shop-package';

interface Window {
  range: number;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
}

type Row = { date: Date } & Record<string, unknown>;

/**
 * Insights charts (S-14, S-15). Reads only the daily rollups (refreshed every
 * 15 minutes by the worker), never the raw events. A period total is the sum
 * of its days; "change" compares it with the period just before. On a plan
 * without "all insights" (Free) only followers and visitors are returned.
 */
@Injectable()
export class InsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async shop(shopId: string, range: number, now = new Date()): Promise<ShopInsights> {
    const w = window(range, now);
    const [shop, rows] = await Promise.all([
      this.prisma.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { followerCount: true, planCode: true },
      }),
      this.prisma.shopDailyStats.findMany({
        where: { shopId, date: { gte: day(w.prevFrom), lte: day(w.to) } },
      }),
    ]);
    const all = (await shopPackage(this.prisma, shopId)).allInsights;
    const m = (field: string) => metric(rows, field, w);
    return {
      range,
      from: w.from,
      to: w.to,
      followerCount: shop.followerCount,
      allInsights: all,
      metrics: {
        followers: m('newFollowers'),
        visitors: m('visitors'),
        likes: all ? m('likes') : null,
        couponClicks: all ? m('couponClicks') : null,
        itemClicks: all ? m('itemClicks') : null,
        buyers: all ? m('buyers') : null,
        claims: all ? m('claims') : null,
        redemptions: all ? m('redemptions') : null,
        orders: all ? m('orders') : null,
      },
    };
  }

  /** Per-offer totals for the period (S-15), newest offers first. */
  async offers(shopId: string, range: number, now = new Date()): Promise<OfferStatsList> {
    const w = window(range, now);
    const offers = await this.prisma.offer.findMany({
      where: { shopId, publishedAt: { not: null } },
      orderBy: { publishedAt: 'desc' },
      take: 100,
      select: { id: true, title: true, validTo: true, purgedAt: true },
    });
    const ids = offers.map((o) => o.id);
    // Views since publishing, whatever the range: all a deleted post has left (14 Dec 2026).
    const lifetime = await this.prisma.offerDailyStats.groupBy({
      by: ['offerId'],
      where: { offerId: { in: ids } },
      _sum: { views: true },
    });
    const totalViews = new Map(lifetime.map((s) => [s.offerId, s._sum.views ?? 0]));
    const sums = await this.prisma.offerDailyStats.groupBy({
      by: ['offerId'],
      where: {
        offerId: { in: ids },
        date: { gte: day(w.from), lte: day(w.to) },
      },
      _sum: {
        views: true,
        likes: true,
        couponClicks: true,
        claims: true,
        redemptions: true,
        orders: true,
      },
    });
    const byOffer = new Map(sums.map((s) => [s.offerId, s._sum]));
    return {
      range,
      from: w.from,
      to: w.to,
      offers: offers.map((o) => {
        const s = byOffer.get(o.id);
        return {
          offerId: o.id,
          title: o.title,
          validTo: o.validTo.toISOString(),
          totalViews: totalViews.get(o.id) ?? 0,
          deleted: o.purgedAt !== null,
          views: s?.views ?? 0,
          likes: s?.likes ?? 0,
          couponClicks: s?.couponClicks ?? 0,
          claims: s?.claims ?? 0,
          redemptions: s?.redemptions ?? 0,
          orders: s?.orders ?? 0,
        };
      }),
    };
  }

  async offer(
    shopId: string,
    offerId: string,
    range: number,
    now = new Date(),
  ): Promise<OfferInsights> {
    const offer = await this.prisma.offer.findFirst({
      where: { id: offerId, shopId },
      select: { id: true, title: true, purgedAt: true },
    });
    if (!offer) throw new AppError(ErrorCode.NOT_FOUND, 'Offer not found.', HttpStatus.NOT_FOUND);
    const w = window(range, now);
    const rows = await this.prisma.offerDailyStats.findMany({
      where: { offerId, date: { gte: day(w.prevFrom), lte: day(w.to) } },
    });
    const m = (field: string) => metric(rows, field, w);
    return {
      offerId: offer.id,
      title: offer.title,
      deleted: offer.purgedAt !== null,
      range,
      from: w.from,
      to: w.to,
      metrics: {
        views: m('views'),
        likes: m('likes'),
        couponClicks: m('couponClicks'),
        claims: m('claims'),
        redemptions: m('redemptions'),
        orders: m('orders'),
      },
    };
  }
}

/** The last `range` India days up to today, and the same length before it. */
export function window(range: number, now: Date): Window {
  const to = indiaDate(now);
  const from = addDaysToDate(to, -(range - 1));
  return {
    range,
    from,
    to,
    prevFrom: addDaysToDate(from, -range),
    prevTo: addDaysToDate(from, -1),
  };
}

/** Daily series (missing days are 0), the total, and the change vs the period before. */
export function metric(rows: Row[], field: string, w: Window): InsightMetric {
  const byDate = new Map(
    rows.map((r) => [r.date.toISOString().slice(0, 10), Number(r[field] ?? 0)]),
  );
  const series = [];
  for (let d = w.from; d <= w.to; d = addDaysToDate(d, 1)) {
    series.push({ date: d, value: byDate.get(d) ?? 0 });
  }
  let previousTotal = 0;
  for (let d = w.prevFrom; d <= w.prevTo; d = addDaysToDate(d, 1))
    previousTotal += byDate.get(d) ?? 0;
  const total = series.reduce((sum, p) => sum + p.value, 0);
  return {
    total,
    previousTotal,
    changePercent:
      previousTotal === 0
        ? null
        : Math.round(((total - previousTotal) / previousTotal) * 1000) / 10,
    series,
  };
}

/** A `@db.Date` value for "YYYY-MM-DD". */
function day(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}
