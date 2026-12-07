import { Injectable } from '@nestjs/common';
import {
  type AdminBanner,
  type AdminBannerPage,
  type adminBannerQuerySchema,
  BANNER_ACTIONS,
  type BannerAction,
  type bannerActionSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { ShopMediaService } from '../shops/shop-media.service';
import {
  adminBannerSelect,
  bannerNotFound,
  bannerStateInvalid,
  toAdminBanner,
} from './banner.mapper';

type Query = z.output<typeof adminBannerQuerySchema>;
type Action = z.output<typeof bannerActionSchema>;

/** What the owner is told for each action. */
const TOLD: Record<BannerAction, string> = {
  approve: 'Your banner is approved',
  reject: 'Your banner was not approved',
  pause: 'Adsapp paused your banner',
  restore: 'Your banner is back',
  remove: 'Adsapp removed your banner',
};

/**
 * Banner review (A-11c). Everyone on the team sees the queue; managers and
 * above approve or reject new and edited banners, and pause, restore or
 * remove approved ones (BANNER_ACTIONS). Every action is logged and the owner
 * is told, with the reason.
 */
@Injectable()
export class BannerReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
    private readonly media: ShopMediaService,
  ) {}

  /** Waiting for review: oldest first. Any other status: newest first. */
  async queue(q: Query): Promise<AdminBannerPage> {
    const oldestFirst = q.status === 'pending_review';
    const rows = await this.prisma.banner.findMany({
      where: {
        status: q.status,
        ...(q.shopId && { shopId: q.shopId }),
        ...(q.cursor && { id: oldestFirst ? { gt: q.cursor } : { lt: q.cursor } }),
      },
      orderBy: { id: oldestFirst ? 'asc' : 'desc' },
      take: q.limit + 1,
      select: adminBannerSelect,
    });
    const now = new Date();
    const page = rows.slice(0, q.limit);
    return {
      items: page.map((r) => toAdminBanner(r, this.url, now)),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async detail(id: string): Promise<AdminBanner> {
    const row = await this.prisma.banner.findUnique({ where: { id }, select: adminBannerSelect });
    if (!row) throw bannerNotFound();
    return toAdminBanner(row, this.url);
  }

  async act(actorId: string, id: string, input: Action, ip: string | null): Promise<AdminBanner> {
    const move = BANNER_ACTIONS[input.action];
    const now = new Date();
    const reviewing = input.action === 'approve' || input.action === 'reject';
    const banner = await this.prisma.$transaction(async (tx) => {
      const before = await tx.banner.findUnique({
        where: { id },
        select: { status: true, shop: { select: { id: true, ownerId: true } } },
      });
      if (!before) throw bannerNotFound();
      const { count } = await tx.banner.updateMany({
        where: { id, status: { in: [...move.from] } },
        data: {
          status: move.to,
          statusReason: move.to === 'active' ? null : (input.reason ?? null),
          ...(reviewing && { reviewedById: actorId, reviewedAt: now }),
        },
      });
      if (count === 0) {
        throw bannerStateInvalid(
          before.status,
          `A banner that is ${before.status.replace('_', ' ')} can't be ${PAST[input.action]}.`,
        );
      }
      await logActivity(tx, {
        actorId,
        action: `banner.${input.action}`,
        targetType: 'banner',
        targetId: id,
        before: { status: before.status },
        after: { status: move.to, reason: input.reason ?? null },
        ip,
      });
      return before;
    });

    await this.notifier.notify([
      {
        userId: banner.shop.ownerId,
        type: 'banner_update',
        title: TOLD[input.action],
        body: input.reason ?? 'It shows at the top of the feed near your shop between its dates.',
        link: '/shop/banners',
        shopId: banner.shop.id,
      },
    ]);
    return this.detail(id);
  }

  private readonly url = (key: string) => this.media.url(key);
}

const PAST: Record<BannerAction, string> = {
  approve: 'approved',
  reject: 'rejected',
  pause: 'paused',
  restore: 'restored',
  remove: 'removed',
};
