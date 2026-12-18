import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  type ModerationGroup,
  type ModerationQueue,
  type moderationQueueQuerySchema,
  type ModerationResult,
  type moderationResolveSchema,
  REPORT_RULES,
  type ReportReason,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { MailService } from '../../infra/mail/mail.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { ApprovalRequestsService } from '../approvals/approval-requests.service';
import type { RequestUser } from '../auth/decorators';
import { NotifierService } from '../notifications/notifier.service';
import { ShopStatusService } from './shop-status.service';

type QueueQuery = z.output<typeof moderationQueueQuerySchema>;
type Resolve = z.output<typeof moderationResolveSchema>;
export type ContentRef = NonNullable<Resolve['content']>;

const DAY = 86_400_000;

const reportInclude = {
  reporter: { select: { id: true, name: true, canReport: true } },
} satisfies Prisma.ReportInclude;

type ReportRow = Prisma.ReportGetPayload<{ include: typeof reportInclude }>;

interface QueueShop {
  id: string;
  name: string;
  slug: string;
  status: ModerationGroup['shop']['status'];
  statusReason: string | null;
}

/**
 * The moderation queue (A-11): open reports grouped by shop, shops with the
 * most reports first. Only a manager or above pauses a shop; nothing is automatic. Actions settle the shop's open reports (or the ones picked):
 *  - dismiss: nothing wrong, and a
 *    reporter with 3 dismissed reports in 90 days loses the report option;
 *  - restore: dismiss, and make the shop live however it was paused;
 *  - warn: the owner gets the note as a warning;
 *  - remove_content: one offer or coupon removed, or one item hidden
 *    (support can only ask: an approval request for the super admin);
 *  - pause / suspend the shop.
 * The owner and the reporters are told the outcome; everything is logged.
 */
@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly shopStatus: ShopStatusService,
    private readonly notifier: NotifierService,
    private readonly approvals: ApprovalRequestsService,
    private readonly mail: MailService,
  ) {}

  async queue(q: QueueQuery): Promise<ModerationQueue> {
    const since = new Date(Date.now() - 30 * DAY);
    // Shop content only: event reports have no shop and have their own queue (A-11b).
    // Ranked and paged in the database: one page of shops, never every reported shop.
    const grouped = await this.prisma.report.groupBy({
      by: ['shopId'],
      where: {
        shopId: { not: null },
        ...(q.view === 'open'
          ? { status: 'open' as const }
          : { status: { not: 'open' as const }, handledAt: { gte: since } }),
      },
      _count: { _all: true },
      _max: { createdAt: true, handledAt: true },
      orderBy:
        q.view === 'handled'
          ? [{ _max: { handledAt: 'desc' } }, { shopId: 'asc' }]
          : [{ _count: { shopId: 'desc' } }, { _max: { createdAt: 'desc' } }, { shopId: 'asc' }],
      skip: (q.page - 1) * q.limit,
      take: q.limit + 1,
    });
    const nextPage = grouped.length > q.limit ? q.page + 1 : null;
    const counts = grouped
      .slice(0, q.limit)
      .flatMap((c) => (c.shopId ? [{ ...c, shopId: c.shopId }] : []));
    const shops = await this.prisma.shop.findMany({
      where: { id: { in: counts.map((c) => c.shopId) } },
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        statusReason: true,
      },
    });
    const byId = new Map(shops.map((s) => [s.id, s]));
    const ordered = counts.filter((c) => byId.has(c.shopId));

    const reports = await this.prisma.report.findMany({
      where: {
        shopId: { in: ordered.map((c) => c.shopId) },
        ...(q.view === 'open'
          ? { status: 'open' }
          : { status: { not: 'open' }, handledAt: { gte: since } }),
      },
      orderBy: { createdAt: 'desc' },
      include: reportInclude,
    });
    const titles = await this.titles(reports);
    return {
      groups: ordered.map((c) =>
        this.group(
          byId.get(c.shopId)!,
          reports.filter((r) => r.shopId === c.shopId),
          titles,
        ),
      ),
      nextPage,
    };
  }

  async resolve(
    actor: RequestUser,
    shopId: string,
    input: Resolve,
    ip: string | null,
  ): Promise<ModerationResult> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { id: true, name: true, status: true, ownerId: true },
    });
    if (!shop) throw new AppError(ErrorCode.NOT_FOUND, 'Shop not found.', HttpStatus.NOT_FOUND);

    if (actor.role === 'support') {
      if (input.action !== 'remove_content') {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Support can only ask for content to be removed.',
          HttpStatus.FORBIDDEN,
        );
      }
      await this.assertContent(shopId, input.content!);
      const requested = await this.approvals.request(
        actor,
        {
          type: 'remove_content',
          targetType: input.content!.type,
          targetId: input.content!.id,
          payload: {
            shopId,
            ...input.content!,
            note: input.note,
            reportIds: input.reportIds ?? [],
          },
          reason: input.note,
        },
        ip,
      );
      return { ...requested, reportsResolved: 0, shopStatus: shop.status };
    }

    const reports = await this.prisma.report.findMany({
      where: { shopId, status: 'open', ...(input.reportIds && { id: { in: input.reportIds } }) },
      select: { id: true, reporterId: true },
    });
    const dismissed = input.action === 'dismiss' || input.action === 'restore';

    switch (input.action) {
      case 'remove_content':
        await this.removeContent(actor.id, shopId, input.content!, input.note, ip);
        break;
      case 'pause':
      case 'suspend':
        await this.shopStatus.apply(shopId, input.action, input.note, { id: actor.id, ip });
        break;
      case 'restore':
        await this.shopStatus.apply(shopId, 'restore', input.note, { id: actor.id, ip });
        break;
      case 'dismiss':
        break;
      case 'warn':
        await this.warn(shop, input.note);
        break;
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      if (reports.length > 0) {
        await tx.report.updateMany({
          where: { id: { in: reports.map((r) => r.id) }, status: 'open' },
          data: {
            status: dismissed ? 'dismissed' : 'actioned',
            handledById: actor.id,
            handledAt: now,
            resolutionNote: input.note,
          },
        });
      }
      await logActivity(tx, {
        actorId: actor.id,
        action: `moderation.${input.action}`,
        targetType: 'shop',
        targetId: shopId,
        after: {
          reports: reports.length,
          note: input.note,
          ...(input.content && { content: input.content }),
        },
        ip,
      });
    });

    await this.tellReporters(reports, shop.name, dismissed, shopId);
    if (dismissed)
      await this.checkFalseReporters(
        reports.map((r) => r.reporterId),
        actor.id,
      );
    const after = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { status: true },
    });
    return {
      status: 'done',
      approvalId: null,
      reportsResolved: reports.length,
      shopStatus: after.status,
    };
  }

  /**
   * Removes one offer, coupon or item for good (also run when the super admin
   * approves). A removed coupon stays off and a removed item stays hidden:
   * `removedAt` stops the shop switching them back on.
   */
  async removeContent(
    actorId: string,
    shopId: string,
    content: ContentRef,
    note: string,
    ip: string | null = null,
  ): Promise<void> {
    await this.assertContent(shopId, content);
    const title = await this.prisma.$transaction(async (tx) => {
      const removedAt = new Date();
      let name: string;
      if (content.type === 'offer') {
        const offer = await tx.offer.update({
          where: { id: content.id },
          data: { status: 'removed', statusReason: note },
          select: { title: true },
        });
        await tx.coupon.updateMany({ where: { offerId: content.id }, data: { isActive: false } });
        name = `Offer "${offer.title}"`;
      } else if (content.type === 'coupon') {
        const coupon = await tx.coupon.update({
          where: { id: content.id },
          data: { isActive: false, removedAt },
          select: { offer: { select: { title: true } } },
        });
        name = `The coupon on "${coupon.offer.title}"`;
      } else {
        const item = await tx.item.update({
          where: { id: content.id },
          data: { isHidden: true, removedAt },
          select: { name: true },
        });
        name = `Item "${item.name}"`;
      }
      await logActivity(tx, {
        actorId,
        action: 'content.remove',
        targetType: content.type,
        targetId: content.id,
        after: { shopId, note },
        ip,
      });
      return name;
    });
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { ownerId: true },
    });
    await this.notifier.notify([
      {
        userId: shop.ownerId,
        type: 'shop_status',
        shopId,
        title: `${title} was removed by Adsapp`,
        body: `${note} Contact support if you think this is a mistake.`,
        link: '/shop',
      },
    ]);
  }

  private async warn(
    shop: { id: string; name: string; ownerId: string },
    note: string,
  ): Promise<void> {
    await this.notifier.notify([
      {
        userId: shop.ownerId,
        type: 'shop_status',
        shopId: shop.id,
        title: 'Warning from Adsapp',
        body: note,
        link: '/shop',
      },
    ]);
    const owner = await this.prisma.user.findUnique({
      where: { id: shop.ownerId },
      select: { email: true },
    });
    if (owner?.email) {
      await this.mail
        .send({
          to: owner.email,
          subject: `Warning about ${shop.name}`,
          text: `${note}\n\n— Adsapp`,
        })
        .catch((error: unknown) => this.logger.warn(`Warning email failed: ${String(error)}`));
    }
  }

  private async tellReporters(
    reports: { reporterId: string }[],
    shopName: string,
    dismissed: boolean,
    shopId: string,
  ): Promise<void> {
    const reporters = [...new Set(reports.map((r) => r.reporterId))];
    await this.notifier.notify(
      reporters.map((userId) => ({
        userId,
        type: 'report_outcome' as const,
        shopId,
        title: 'About your report',
        body: dismissed
          ? `We checked ${shopName} and didn't find a problem. Thanks for telling us.`
          : `Thanks for your report: we took action on ${shopName}.`,
        link: null,
      })),
    );
  }

  /** 3 dismissed reports in 90 days (shop or event reports): the reporter loses the report option (U-20a). */
  async checkFalseReporters(reporterIds: string[], actorId: string): Promise<void> {
    const since = new Date(Date.now() - REPORT_RULES.FALSE_REPORTS_WINDOW_DAYS * DAY);
    for (const reporterId of new Set(reporterIds)) {
      const dismissed = await this.prisma.report.count({
        where: { reporterId, status: 'dismissed', handledAt: { gte: since } },
      });
      if (dismissed < REPORT_RULES.FALSE_REPORTS_LIMIT) continue;
      const { count } = await this.prisma.user.updateMany({
        where: { id: reporterId, canReport: true },
        data: { canReport: false },
      });
      if (count > 0) {
        await logActivity(this.prisma, {
          actorId,
          action: 'user.report_option_lost',
          targetType: 'user',
          targetId: reporterId,
          after: { dismissedReports: dismissed },
        });
      }
    }
  }

  private async assertContent(shopId: string, content: ContentRef): Promise<void> {
    const where = { id: content.id, shopId };
    const found =
      content.type === 'offer'
        ? await this.prisma.offer.findFirst({ where, select: { id: true } })
        : content.type === 'coupon'
          ? await this.prisma.coupon.findFirst({ where, select: { id: true } })
          : await this.prisma.item.findFirst({ where, select: { id: true } });
    if (!found) {
      throw new AppError(
        ErrorCode.NOT_FOUND,
        `That ${content.type} isn't in this shop.`,
        HttpStatus.NOT_FOUND,
      );
    }
  }

  /** Offer titles and item names for the reported targets. */
  private async titles(reports: ReportRow[]): Promise<Map<string, string>> {
    const ids = (type: string) =>
      reports.filter((r) => r.targetType === type).map((r) => r.targetId);
    const [offers, coupons, items] = await Promise.all([
      this.prisma.offer.findMany({
        where: { id: { in: ids('offer') } },
        select: { id: true, title: true },
      }),
      this.prisma.coupon.findMany({
        where: { id: { in: ids('coupon') } },
        select: { id: true, offer: { select: { title: true } } },
      }),
      this.prisma.item.findMany({
        where: { id: { in: ids('item') } },
        select: { id: true, name: true },
      }),
    ]);
    return new Map([
      ...offers.map((o) => [o.id, o.title] as const),
      ...coupons.map((c) => [c.id, `Coupon: ${c.offer.title}`] as const),
      ...items.map((i) => [i.id, i.name] as const),
    ]);
  }

  private group(
    shop: QueueShop,
    reports: ReportRow[],
    titles: Map<string, string>,
  ): ModerationGroup {
    const open = reports.filter((r) => r.status === 'open');
    const reasons = new Map<ReportReason, number>();
    for (const r of reports) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
    return {
      shop,
      openReports: open.length,
      reporters: new Set(open.map((r) => r.reporterId)).size,
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })),
      lastReportAt: (reports[0]?.createdAt ?? new Date()).toISOString(),
      reports: reports.slice(0, 50).map((r) => ({
        id: r.id,
        targetType: r.targetType,
        targetId: r.targetId,
        targetTitle: r.targetType === 'shop' ? null : (titles.get(r.targetId) ?? null),
        reason: r.reason,
        note: r.note,
        photo: r.photo ? this.storage.media(r.photo) : null,
        status: r.status,
        resolutionNote: r.resolutionNote,
        reporter: r.reporter,
        createdAt: r.createdAt.toISOString(),
        handledAt: r.handledAt?.toISOString() ?? null,
      })),
    };
  }
}
