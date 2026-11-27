import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type createReportSchema,
  ErrorCode,
  REPORT_RULES,
  type ReportReceipt,
  type reportUploadSchema,
  type UploadTicket,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { NotifierService } from '../notifications/notifier.service';

type CreateReport = z.output<typeof createReportSchema>;
type ReportUpload = z.output<typeof reportUploadSchema>;

const DAY = 86_400_000;
/** Reports per user per day, on top of the one-per-shop rule. */
const DAILY_LIMIT = 10;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;

/**
 * Reporting a fake or unwanted shop, offer, coupon or item (U-20a). Logged-in
 * users only; one report per user per shop every 30 days. When the 3rd different
 * user has an open report on a shop, managers are alerted; the shop stays live
 * until a manager or above pauses it (nothing is paused automatically). Users who
 * lost the report option after repeated dismissed reports can't report.
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly storage: StorageService,
    private readonly notifier: NotifierService,
  ) {}

  /** A pre-signed upload for the report's photo (`reports/<userId>/…`). */
  async upload(userId: string, input: ReportUpload): Promise<UploadTicket> {
    await this.rateLimit.consume(`report-upload:${userId}`, 20, 86_400);
    const key = `reports/${userId}/${randomUUID()}.${EXT[input.contentType]}`;
    const put = await this.storage.presignPut(key, input.contentType, input.size);
    return { key, ...put };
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
    if (input.photo && !input.photo.startsWith(`reports/${userId}/`)) {
      throw new AppError(
        ErrorCode.MEDIA_INVALID,
        'Upload the photo again.',
        HttpStatus.BAD_REQUEST,
        {
          field: 'photo',
        },
      );
    }
    await this.rateLimit.consume(
      `reports:${userId}`,
      DAILY_LIMIT,
      86_400,
      'Too many reports today.',
    );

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

  private async alertManagers(shopId: string, shopName: string, reporters: number): Promise<void> {
    const staff = await this.prisma.user.findMany({
      where: { role: { in: ['super_admin', 'admin', 'manager'] }, status: 'active' },
      select: { id: true },
    });
    await this.notifier.notify(
      staff.map((u) => ({
        userId: u.id,
        type: 'system' as const,
        shopId,
        title: `Reported by ${reporters} users: ${shopName}`,
        body: 'Review the reports in moderation and pause the shop if needed.',
        link: `/moderation?shop=${shopId}`,
      })),
    );
  }
}

function notFound(): AppError {
  return new AppError(ErrorCode.NOT_FOUND, 'This is not on Adsapp any more.', HttpStatus.NOT_FOUND);
}
