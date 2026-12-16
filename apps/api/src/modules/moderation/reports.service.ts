import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type createReportSchema,
  ErrorCode,
  REPORT_RULES,
  type ReportReceipt,
  type reportUploadSchema,
  type UploadTicket,
  type Media,
  MediaProfile,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { SettingsService } from '../../common/settings/settings.service';
import { requireCreator } from '../creators/creator-access';
import { NotifierService } from '../notifications/notifier.service';
import { MediaService } from '../media/media.service';

type CreateReport = z.output<typeof createReportSchema>;
type ReportUpload = z.output<typeof reportUploadSchema>;

const DAY = 86_400_000;
const reportPhotoPrefix = (userId: string) => `reports/${userId}/`;
/** Reports per user per day, on top of the one-per-shop rule. */
const DAILY_LIMIT = 10;

/**
 * Reporting a fake or unwanted shop, offer, coupon or item (U-20a), or a local
 * event (U-33). Logged-in users only; one report per user per shop every 30
 * days, and one per user per event. When the 3rd different user has an open
 * report on a shop or an event, managers are alerted; it stays live until a
 * manager or above acts (nothing is paused or hidden automatically, rule 8).
 * Users who lost the report option after repeated dismissed reports can't report.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly storage: StorageService,
    private readonly notifier: NotifierService,
    private readonly settings: SettingsService,
    private readonly media: MediaService,
  ) {}

  /** A pre-signed upload for the report's photo (`reports/<userId>/…`); then `confirmUpload`. */
  async upload(userId: string, input: ReportUpload): Promise<UploadTicket> {
    await this.rateLimit.consume(`report-upload:${userId}`, 20, 86_400);
    return this.media.ticket(reportPhotoPrefix(userId), input.contentType, input.size);
  }

  /** Checks and resizes the uploaded photo; returns the key to send as `photo`. */
  confirmUpload(userId: string, key: string): Promise<Media> {
    return this.media.confirm(
      `user:${userId}`,
      key,
      reportPhotoPrefix(userId),
      MediaProfile.REPORT,
    );
  }

  async create(userId: string, input: CreateReport): Promise<ReportReceipt> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { canReport: true },
    });
    if (!user.canReport) {
      throw new AppError(
        ErrorCode.REPORTING_DISABLED,
        "You can't send reports any more because several of your reports were not confirmed.",
        HttpStatus.FORBIDDEN,
      );
    }
    if (input.photo)
      await this.media.assertImages(reportPhotoPrefix(userId), [input.photo], 'photo');
    await this.rateLimit.consume(
      `reports:${userId}`,
      DAILY_LIMIT,
      86_400,
      'Too many reports today.',
    );

    if (input.targetType === 'event') return this.reportEvent(userId, input);
    if (input.targetType === 'video') return this.reportVideo(userId, input);
    if (input.targetType === 'reel_request') return this.reportReelRequest(userId, input);

    const shopId = await this.shopOf(input.targetType, input.targetId);
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { ownerId: true, status: true, name: true },
    });
    if (!shop || shop.status === 'setting_up') throw notFound();
    if (shop.ownerId === userId) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        "You can't report your own shop.",
        HttpStatus.FORBIDDEN,
      );
    }

    const now = new Date();
    const { id, reporters } = await this.prisma.$transaction(async (tx) => {
      // One report per user per shop per 30 days; the lock stops a double tap.
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const recent = await tx.report.findFirst({
        where: {
          reporterId: userId,
          shopId,
          createdAt: { gt: new Date(now.getTime() - REPORT_RULES.COOLDOWN_DAYS * DAY) },
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (recent) {
        const retryAfter = Math.ceil(
          (recent.createdAt.getTime() + REPORT_RULES.COOLDOWN_DAYS * DAY - now.getTime()) / 1000,
        );
        throw new AppError(
          ErrorCode.ALREADY_REPORTED,
          'You already reported this shop. Our team is checking it.',
          HttpStatus.CONFLICT,
          { retryAfter },
        );
      }
      const report = await tx.report.create({
        data: {
          reporterId: userId,
          shopId,
          targetType: input.targetType,
          targetId: input.targetId,
          reason: input.reason,
          note: input.note ?? null,
          photo: input.photo ?? null,
        },
        select: { id: true },
      });
      const open = await tx.report.findMany({
        where: { shopId, status: 'open' },
        distinct: ['reporterId'],
        select: { reporterId: true },
      });
      return { id: report.id, reporters: open.length };
    });

    // Alert once, when the third different user reports; the shop stays live until a manager decides.
    if (reporters === REPORT_RULES.ALERT_REPORTERS) {
      await this.alertManagers(shopId, shop.name, reporters);
    }
    return { id, message: 'Thanks, our team will check.' };
  }

  /** U-33: a live event; event reports have no shop and are grouped by event (A-11b). */
  private async reportEvent(userId: string, input: CreateReport): Promise<ReportReceipt> {
    const event = await this.prisma.localEvent.findFirst({
      where: { id: input.targetId, status: 'live', endsAt: { gt: new Date() } },
      select: { id: true, title: true, userId: true },
    });
    if (!event) throw notFound();
    return this.reportOne(userId, input, {
      targetId: event.id,
      ownerId: event.userId,
      shopId: null,
      noun: 'event',
      alertTitle: `event "${event.title}"`,
      alertBody: 'Check the event in moderation and pause or remove it if it breaks the rules.',
      link: `/moderation/events?event=${event.id}`,
    });
  }

  /** U-27: a live video; no shop, grouped by video (A-11a). */
  private async reportVideo(userId: string, input: CreateReport): Promise<ReportReceipt> {
    const video = await this.prisma.creatorVideo.findFirst({
      where: { id: input.targetId, status: 'live' },
      select: { id: true, title: true, userId: true },
    });
    if (!video) throw notFound();
    return this.reportOne(userId, input, {
      targetId: video.id,
      ownerId: video.userId,
      shopId: null,
      noun: 'video',
      alertTitle: `video "${video.title}"`,
      alertBody: 'Check the video in moderation and hide or remove it if it breaks the rules.',
      link: `/moderation/videos?video=${video.id}`,
    });
  }

  /** CR-14: an open reel request, by creators only; it carries the shop (A-11). */
  private async reportReelRequest(userId: string, input: CreateReport): Promise<ReportReceipt> {
    const { creatorsEnabled, reelRequestsEnabled } = await this.settings.get();
    await requireCreator(this.prisma, userId, creatorsEnabled && reelRequestsEnabled);
    const request = await this.prisma.reelRequest.findFirst({
      where: { id: input.targetId, status: 'open', endsAt: { gt: new Date() } },
      select: { id: true, title: true, shopId: true, shop: { select: { ownerId: true } } },
    });
    if (!request) throw notFound();
    return this.reportOne(userId, input, {
      targetId: request.id,
      ownerId: request.shop.ownerId,
      shopId: request.shopId,
      noun: 'reel request',
      alertTitle: `reel request "${request.title}"`,
      alertBody: 'Check the request in moderation and remove it or pause the shop if needed.',
      link: `/moderation?shop=${request.shopId}`,
    });
  }

  /**
   * One report per user per target (events, videos, reel requests). The 3rd
   * different user with an open report alerts the managers; nothing is hidden.
   */
  private async reportOne(
    userId: string,
    input: CreateReport,
    t: {
      targetId: string;
      ownerId: string;
      shopId: string | null;
      noun: string;
      alertTitle: string;
      alertBody: string;
      link: string;
    },
  ): Promise<ReportReceipt> {
    if (t.ownerId === userId) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `You can't report your own ${t.noun}.`,
        HttpStatus.FORBIDDEN,
      );
    }
    const { id, reporters } = await this.prisma.$transaction(async (tx) => {
      // One report per user per target; the lock stops a double tap.
      await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      const before = await tx.report.findFirst({
        where: { reporterId: userId, targetType: input.targetType, targetId: t.targetId },
        select: { id: true },
      });
      if (before) {
        throw new AppError(
          ErrorCode.ALREADY_REPORTED,
          `You already reported this ${t.noun}. Our team is checking it.`,
          HttpStatus.CONFLICT,
        );
      }
      const report = await tx.report.create({
        data: {
          reporterId: userId,
          shopId: t.shopId,
          targetType: input.targetType,
          targetId: t.targetId,
          reason: input.reason,
          note: input.note ?? null,
          photo: input.photo ?? null,
        },
        select: { id: true },
      });
      const open = await tx.report.findMany({
        where: { targetType: input.targetType, targetId: t.targetId, status: 'open' },
        distinct: ['reporterId'],
        select: { reporterId: true },
      });
      return { id: report.id, reporters: open.length };
    });
    if (reporters === REPORT_RULES.ALERT_REPORTERS) {
      await this.alert(
        `Reported by ${reporters} users: ${t.alertTitle}`,
        t.alertBody,
        t.link,
        t.shopId ?? undefined,
      );
    }
    return { id, message: 'Thanks, our team will check.' };
  }

  /** The shop a reported thing belongs to. */
  private async shopOf(type: CreateReport['targetType'], id: string): Promise<string> {
    const select = { shopId: true } as const;
    const row =
      type === 'shop'
        ? await this.prisma.shop
            .findUnique({ where: { id }, select: { id: true } })
            .then((s) => s && { shopId: s.id })
        : type === 'offer'
          ? await this.prisma.offer.findUnique({ where: { id }, select })
          : type === 'coupon'
            ? await this.prisma.coupon.findUnique({ where: { id }, select })
            : await this.prisma.item.findUnique({ where: { id }, select });
    if (!row) throw notFound();
    return row.shopId;
  }

  private alertManagers(shopId: string, shopName: string, reporters: number): Promise<void> {
    return this.alert(
      `Reported by ${reporters} users: ${shopName}`,
      'Review the reports in moderation and pause the shop if needed.',
      `/moderation?shop=${shopId}`,
      shopId,
    );
  }

  /** Bell (and push) for every active manager and above. */
  private async alert(title: string, body: string, link: string, shopId?: string): Promise<void> {
    const staff = await this.prisma.user.findMany({
      where: { role: { in: ['super_admin', 'admin', 'manager'] }, status: 'active' },
      select: { id: true },
    });
    await this.notifier.notify(
      staff.map((u) => ({
        userId: u.id,
        type: 'system' as const,
        shopId: shopId ?? null,
        title,
        body,
        link,
      })),
    );
  }
}

function notFound(): AppError {
  return new AppError(ErrorCode.NOT_FOUND, 'This is not on Adsapp any more.', HttpStatus.NOT_FOUND);
}
