import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AdminVideo,
  type AdminVideoDetail,
  type AdminVideoPage,
  type adminVideoQuerySchema,
  ErrorCode,
  type videoActionSchema,
  type videoCorrectionSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { assertInIndia } from '../places/places.service';
import { setVideoLocation, toMyVideo, type VideoRow, videosWhere } from './video-queries';

type Query = z.output<typeof adminVideoQuerySchema>;
type Action = z.output<typeof videoActionSchema>;
type Correction = z.output<typeof videoCorrectionSchema>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Video not found.', HttpStatus.NOT_FOUND);

const TOLD: Record<Action['action'], string | null> = {
  dismiss: null,
  hide: 'Adsapp hid your video',
  restore: 'Your video is back',
  remove: 'Adsapp removed your video',
  block_poster: 'You can no longer post videos on Adsapp',
  unblock_poster: 'You can post videos on Adsapp again',
};

/**
 * Video moderation (A-11a), managers and above. Reports never hide a video:
 * the 3rd different reporter alerts the managers, who check it and dismiss the
 * reports, hide (until restored) or remove the video, correct its place or
 * shop tag, or stop the poster posting videos. Every action has a reason, is
 * logged, settles the open reports and tells the poster and the reporters.
 */
@Injectable()
export class VideoModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
  ) {}

  /** Videos with open reports, most reporters first (view=all: every video, newest first). */
  async queue(q: Query): Promise<AdminVideoPage> {
    const open = q.view === 'open';
    const ids = open
      ? (
          await this.prisma.report.groupBy({
            by: ['targetId'],
            where: { targetType: 'video', status: 'open' },
            _count: { reporterId: true },
            orderBy: { _count: { reporterId: 'desc' } },
            take: q.limit,
          })
        ).map((g) => g.targetId)
      : null;
    const where = Prisma.sql`${ids ? Prisma.sql`v.id = ANY(${ids}::uuid[])` : Prisma.sql`TRUE`}
      ${q.status ? Prisma.sql`AND v.status = ${q.status}::video_status` : Prisma.empty}
      ${!ids && q.cursor ? Prisma.sql`AND v.id < ${q.cursor}::uuid` : Prisma.empty}`;
    const rows = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(where, Prisma.sql`v.id DESC`, q.limit + 1),
    );
    const items = await this.withReports(rows.slice(0, q.limit));
    if (ids) items.sort((a, b) => b.reporters - a.reporters || b.openReports - a.openReports);
    return {
      items,
      nextCursor: !ids && rows.length > q.limit ? (rows[q.limit - 1]?.id ?? null) : null,
    };
  }

  async detail(id: string): Promise<AdminVideoDetail> {
    const [row] = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(Prisma.sql`v.id = ${id}::uuid`),
    );
    if (!row) throw notFound();
    const [item] = await this.withReports([row]);
    const reports = await this.prisma.report.findMany({
      where: { targetType: 'video', targetId: id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { reporter: { select: { id: true, name: true } } },
    });
    return {
      ...item!,
      reports: reports.map((r) => ({
        id: r.id,
        reason: r.reason,
        note: r.note,
        status: r.status,
        reporter: r.reporter,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async act(
    actorId: string,
    id: string,
    input: Action,
    ip: string | null,
  ): Promise<AdminVideoDetail> {
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const video = await tx.creatorVideo.findUnique({
        where: { id },
        select: { status: true, userId: true, title: true },
      });
      if (!video) throw notFound();
      const next = nextStatus(video.status, input.action);
      if (next === 'invalid') {
        throw new AppError(
          ErrorCode.CONFLICT,
          `A ${video.status} video can't be ${input.action === 'restore' ? 'restored' : input.action + 'd'}.`,
          HttpStatus.CONFLICT,
          { status: video.status },
        );
      }
      if (next) {
        await tx.creatorVideo.update({
          where: { id },
          data: { status: next, statusReason: next === 'live' ? null : input.reason },
        });
      }
      if (input.action === 'block_poster' || input.action === 'unblock_poster') {
        await tx.user.update({
          where: { id: video.userId },
          data: { canPostVideos: input.action === 'unblock_poster' },
        });
      }
      const settled = await tx.report.findMany({
        where: { targetType: 'video', targetId: id, status: 'open' },
        select: { reporterId: true },
        distinct: ['reporterId'],
      });
      if (input.action !== 'restore' && input.action !== 'unblock_poster') {
        await tx.report.updateMany({
          where: { targetType: 'video', targetId: id, status: 'open' },
          data: {
            status: input.action === 'dismiss' ? 'dismissed' : 'actioned',
            handledById: actorId,
            handledAt: now,
            resolutionNote: input.reason,
          },
        });
      }
      await logActivity(tx, {
        actorId,
        action: `video.${input.action}`,
        targetType: 'video',
        targetId: id,
        before: { status: video.status },
        after: { status: next ?? video.status, reason: input.reason },
        ip,
      });
      return { video, reporters: settled.map((r) => r.reporterId) };
    });

    const title = TOLD[input.action];
    await this.notifier.notify([
      ...(title
        ? [
            {
              userId: result.video.userId,
              type: 'video_update' as const,
              title,
              body: `"${result.video.title}": ${input.reason}`,
              link: '/videos/mine',
            },
          ]
        : []),
      ...(input.action === 'restore' || input.action === 'unblock_poster'
        ? []
        : result.reporters.map((userId) => ({
            userId,
            type: 'report_outcome' as const,
            title: 'Thanks for your report',
            body:
              input.action === 'dismiss'
                ? 'We checked the video and it stays up.'
                : 'We checked the video and took action.',
            link: null,
          }))),
    ]);
    return this.detail(id);
  }

  /** Corrects the place or the shop tag (the poster is told). */
  async correct(
    actorId: string,
    id: string,
    input: Correction,
    ip: string | null,
  ): Promise<AdminVideoDetail> {
    assertInIndia(input.location);
    const video = await this.prisma.$transaction(async (tx) => {
      const before = await tx.creatorVideo.findUnique({
        where: { id },
        select: { userId: true, title: true, placeName: true, shopId: true },
      });
      if (!before) throw notFound();
      await tx.creatorVideo.update({
        where: { id },
        data: { placeName: input.placeName, shopId: input.shopId },
      });
      await setVideoLocation(tx, id, input.location);
      await logActivity(tx, {
        actorId,
        action: 'video.correct',
        targetType: 'video',
        targetId: id,
        before: { placeName: before.placeName, shopId: before.shopId },
        after: { placeName: input.placeName, shopId: input.shopId, reason: input.reason },
        ip,
      });
      return before;
    });
    await this.notifier.notify([
      {
        userId: video.userId,
        type: 'video_update',
        title: 'Adsapp corrected your video’s place',
        body: `"${video.title}": ${input.reason}`,
        link: '/videos/mine',
      },
    ]);
    return this.detail(id);
  }

  private async withReports(rows: VideoRow[]): Promise<AdminVideo[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [reports, posters] = await Promise.all([
      this.prisma.report.findMany({
        where: { targetType: 'video', targetId: { in: ids }, status: 'open' },
        select: { targetId: true, reporterId: true, reason: true },
      }),
      this.prisma.user.findMany({
        where: { id: { in: rows.map((r) => r.user_id) } },
        select: { id: true, name: true, canPostVideos: true },
      }),
    ]);
    return rows.map((r) => {
      const mine = reports.filter((x) => x.targetId === r.id);
      const reasons: Record<string, number> = {};
      for (const x of mine) reasons[x.reason] = (reasons[x.reason] ?? 0) + 1;
      return {
        ...toMyVideo(r),
        poster: posters.find((p) => p.id === r.user_id) ?? {
          id: r.user_id,
          name: null,
          canPostVideos: true,
        },
        openReports: mine.length,
        reporters: new Set(mine.map((x) => x.reporterId)).size,
        reasons,
      };
    });
  }
}

/** The status an action leads to; null = unchanged; 'invalid' = not allowed now. */
function nextStatus(
  current: string,
  action: Action['action'],
): 'live' | 'hidden' | 'removed' | null | 'invalid' {
  switch (action) {
    case 'hide':
      return current === 'live' ? 'hidden' : 'invalid';
    case 'restore':
      return current === 'hidden' ? 'live' : 'invalid';
    case 'remove':
      return current === 'removed' ? 'invalid' : 'removed';
    default:
      return null;
  }
}
