import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  type AdminApplicationDetail,
  type AdminApplicationPage,
  type adminApplicationQuerySchema,
  type AdminCreator,
  type AdminCreatorPage,
  type adminCreatorQuerySchema,
  CREATOR_LIMITS,
  codeNamePart,
  ErrorCode,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import { Prisma } from '../../generated/prisma/client';
import { MailService } from '../../infra/mail/mail.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { NotifierService } from '../notifications/notifier.service';
import { issueCreatorCode } from './creator-codes';
import { placeRefs } from '../places/places.service';
import { toApplication } from './creator.mapper';

type AppQuery = z.output<typeof adminApplicationQuerySchema>;
type CreatorQuery = z.output<typeof adminCreatorQuerySchema>;
type CreatorAction = 'revoke' | 'block' | 'restore';
type CodeAction = 'off' | 'on' | 'replace';

const DAY = 86_400_000;
const notFound = (what: string) =>
  new AppError(ErrorCode.NOT_FOUND, `${what} not found.`, HttpStatus.NOT_FOUND);
const conflict = (message: string) =>
  new AppError(ErrorCode.CONFLICT, message, HttpStatus.CONFLICT);

/**
 * The creator programme in the admin panel, managers and above (CR-15, CR-16,
 * CR-06): the application queue (oldest first) with the YouTube Studio
 * screenshots through 5-minute signed links, approve (makes the code) or
 * reject with a reason; the creators directory with revoke, block and
 * restore; switching a code off or on, or replacing it with a new number.
 * Every action is logged and the creator is told.
 */
@Injectable()
export class CreatorAdminService {
  private readonly logger = new Logger(CreatorAdminService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly storage: StorageService,
    private readonly notifier: NotifierService,
    private readonly mail: MailService,
  ) {}

  async applications(q: AppQuery): Promise<AdminApplicationPage> {
    const rows = await this.prisma.creatorApplication.findMany({
      where: { status: q.status, ...(q.cursor && { id: { gt: q.cursor } }) },
      orderBy: { id: 'asc' }, // uuid v7: oldest first
      take: q.limit + 1,
      include: { user: { select: { id: true, name: true, phone: true } } },
    });
    const page = rows.slice(0, q.limit);
    const [categories, homes] = await Promise.all([
      this.categories(page.flatMap((r) => r.categoryIds)),
      placeRefs(
        this.prisma,
        page.map((r) => r.homePincode),
      ),
    ]);
    return {
      items: page.map((r) => ({ ...toApplication(r, categories, homes), user: r.user })),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async application(id: string): Promise<AdminApplicationDetail> {
    const row = await this.prisma.creatorApplication.findUnique({
      where: { id },
      include: { user: { select: { id: true, name: true, phone: true } } },
    });
    if (!row) throw notFound('Application');
    const [categories, homes, s, screenshots] = await Promise.all([
      this.categories(row.categoryIds),
      placeRefs(this.prisma, [row.homePincode]),
      this.settings.get(),
      row.screenshotsDeletedAt
        ? Promise.resolve([])
        : Promise.all(
            row.screenshots.map((k) =>
              this.storage.presignGet(k, CREATOR_LIMITS.SCREENSHOT_LINK_SECONDS),
            ),
          ),
    ]);
    return {
      ...toApplication(row, categories, homes),
      user: row.user,
      screenshots,
      proposedNamePart: codeNamePart(row.user.name, row.channelHandle),
      minSubscribers: s.creatorMinSubscribers,
    };
  }

  /** Approves: the profile (new, or restored), its code, the user told. */
  async approve(
    actorId: string,
    id: string,
    namePart: string | undefined,
    ip: string | null,
    now = new Date(),
  ): Promise<AdminApplicationDetail> {
    const result = await this.prisma
      .$transaction(async (tx) => {
        const app = await tx.creatorApplication.findUnique({
          where: { id },
          include: { user: { select: { name: true, status: true } } },
        });
        if (!app) throw notFound('Application');
        if (app.status !== 'pending') throw conflict(`This application is already ${app.status}.`);
        if (app.user.status !== 'active') throw conflict('This account is no longer active.');
        const profile = await tx.creatorProfile.findUnique({ where: { userId: app.userId } });
        if (profile?.status === 'blocked')
          throw conflict('This user is blocked from the programme.');
        const data = {
          channelHandle: app.channelHandle,
          channelUrl: app.channelUrl,
          bio: app.bio,
          homePincode: app.homePincode,
          categoryIds: app.categoryIds,
          status: 'active' as const,
          statusReason: null,
          approvedById: actorId,
          approvedAt: now,
        };
        await tx.creatorProfile.upsert({
          where: { userId: app.userId },
          update: data,
          create: { userId: app.userId, ...data },
        });
        const current = await tx.creatorCode.findFirst({
          where: { creatorId: app.userId, status: { in: ['active', 'off'] } },
          select: { id: true, code: true },
        });
        const code = current
          ? await tx.creatorCode.update({
              where: { id: current.id },
              data: { status: 'active' },
              select: { id: true, code: true },
            })
          : await issueCreatorCode(
              tx,
              app.userId,
              namePart ?? codeNamePart(app.user.name, app.channelHandle),
              now,
            );
        await tx.creatorApplication.update({
          where: { id },
          data: { status: 'approved', reviewedById: actorId, reviewedAt: now },
        });
        await logActivity(tx, {
          actorId,
          action: 'creator.approve',
          targetType: 'user',
          targetId: app.userId,
          after: { applicationId: id, channel: app.channelHandle, code: code.code },
          ip,
        });
        return { userId: app.userId, code: code.code };
      })
      .catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw new AppError(
            ErrorCode.CHANNEL_ALREADY_CREATOR,
            'This channel already belongs to another creator.',
            HttpStatus.CONFLICT,
          );
        }
        throw error;
      });
    await this.tell(
      result.userId,
      'You are an Adsapp creator',
      `Your creator code is ${result.code}. Open your Creator dashboard to post reels.`,
      '/creator',
    );
    return this.application(id);
  }

  async reject(
    actorId: string,
    id: string,
    reason: string,
    ip: string | null,
  ): Promise<AdminApplicationDetail> {
    const now = new Date();
    const userId = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.creatorApplication.updateMany({
        where: { id, status: 'pending' },
        data: { status: 'rejected', rejectReason: reason, reviewedById: actorId, reviewedAt: now },
      });
      if (count === 0) throw conflict('This application is not waiting for a decision.');
      const app = await tx.creatorApplication.findUniqueOrThrow({
        where: { id },
        select: { userId: true },
      });
      await logActivity(tx, {
        actorId,
        action: 'creator.reject',
        targetType: 'user',
        targetId: app.userId,
        after: { applicationId: id, reason },
        ip,
      });
      return app.userId;
    });
    const { creatorReapplyDays } = await this.settings.get();
    await this.tell(
      userId,
      'Your creator application was not approved',
      `${reason} You can apply again after ${creatorReapplyDays} days.`,
      '/profile/creator',
    );
    return this.application(id);
  }

  async creators(q: CreatorQuery, now = new Date()): Promise<AdminCreatorPage> {
    const inDistrict = q.district
      ? (
          await this.prisma.pincode.findMany({
            where: { district: { equals: q.district, mode: 'insensitive' } },
            select: { pincode: true },
          })
        ).map((p) => p.pincode)
      : null;
    const rows = await this.prisma.creatorProfile.findMany({
      where: {
        status: q.status ?? { in: ['active', 'revoked', 'blocked'] },
        ...(inDistrict && { homePincode: { in: inDistrict } }),
        ...(q.q && {
          OR: [
            { channelHandle: { contains: q.q.toLowerCase() } },
            { user: { name: { contains: q.q, mode: 'insensitive' } } },
          ],
        }),
        ...(q.cursor && { userId: { lt: q.cursor } }),
      },
      orderBy: { userId: 'desc' },
      take: q.limit + 1,
      include: {
        user: { select: { name: true } },
        codes: { where: { status: { in: ['active', 'off'] } }, take: 1 },
      },
    });
    const page = rows.slice(0, q.limit);
    const items = await this.withNumbers(page, now);
    return { items, nextCursor: rows.length > q.limit ? (page.at(-1)?.userId ?? null) : null };
  }

  async creator(id: string): Promise<AdminCreator> {
    const row = await this.prisma.creatorProfile.findUnique({
      where: { userId: id },
      include: {
        user: { select: { name: true } },
        codes: { where: { status: { in: ['active', 'off'] } }, take: 1 },
      },
    });
    if (!row) throw notFound('Creator');
    const [item] = await this.withNumbers([row], new Date());
    return item!;
  }

  /** Revoke (code stops, reels leave the feed, no posting), block (also no re-applying), restore. */
  async setStatus(
    actorId: string,
    id: string,
    action: CreatorAction,
    reason: string,
    ip: string | null,
  ): Promise<AdminCreator> {
    const to = action === 'revoke' ? 'revoked' : action === 'block' ? 'blocked' : 'active';
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.creatorProfile.findUnique({
        where: { userId: id },
        select: { status: true },
      });
      if (!before || before.status === 'deleted') throw notFound('Creator');
      if (before.status === to) throw conflict(`This creator is already ${to}.`);
      await tx.creatorProfile.update({
        where: { userId: id },
        data: { status: to, statusReason: to === 'active' ? null : reason },
      });
      await logActivity(tx, {
        actorId,
        action: `creator.${action}`,
        targetType: 'user',
        targetId: id,
        before: { status: before.status },
        after: { status: to, reason },
        ip,
      });
    });
    await this.tell(
      id,
      to === 'active' ? 'You are an Adsapp creator again' : 'Your creator status was removed',
      to === 'active'
        ? 'Your code works again and your reels are back in the feed.'
        : `${reason} Your code no longer works and your reels are out of the feed.`,
      to === 'active' ? '/creator' : '/profile/creator',
    );
    return this.creator(id);
  }

  /** Switch the code off or on, or replace it with a new number (the old one never works again). */
  async codeAction(
    actorId: string,
    id: string,
    action: CodeAction,
    reason: string,
    ip: string | null,
  ): Promise<AdminCreator> {
    const now = new Date();
    const code = await this.prisma.$transaction(async (tx) => {
      const current = await tx.creatorCode.findFirst({
        where: { creatorId: id, status: { in: ['active', 'off'] } },
      });
      if (!current) throw notFound('Creator code');
      let after = current.code;
      if (action === 'replace') {
        await tx.creatorCode.update({ where: { id: current.id }, data: { status: 'replaced' } });
        after = (await issueCreatorCode(tx, id, current.namePart, now)).code;
      } else {
        const to = action === 'off' ? 'off' : 'active';
        if (current.status === to) throw conflict(`The code is already ${action}.`);
        await tx.creatorCode.update({ where: { id: current.id }, data: { status: to } });
      }
      await logActivity(tx, {
        actorId,
        action: `creator.code_${action}`,
        targetType: 'user',
        targetId: id,
        before: { code: current.code, status: current.status },
        after: { code: after, reason },
        ip,
      });
      return after;
    });
    await this.tell(
      id,
      action === 'replace' ? 'Your creator code changed' : `Your creator code is ${action}`,
      action === 'replace'
        ? `Your new code is ${code}; the old one no longer works. ${reason}`
        : reason,
      '/creator',
    );
    return this.creator(id);
  }

  private async withNumbers(
    rows: Prisma.CreatorProfileGetPayload<{
      include: {
        user: { select: { name: true } };
        codes: true;
      };
    }>[],
    now: Date,
  ): Promise<AdminCreator[]> {
    const ids = rows.map((r) => r.userId);
    if (ids.length === 0) return [];
    const since = (days: number) => new Date(now.getTime() - days * DAY);
    const [week, month, reels, homes] = await Promise.all([
      this.prisma.codeSignup.groupBy({
        by: ['creatorId'],
        where: { creatorId: { in: ids }, status: 'credited', creditedAt: { gte: since(7) } },
        _count: { _all: true },
      }),
      this.prisma.codeSignup.groupBy({
        by: ['creatorId'],
        where: { creatorId: { in: ids }, status: 'credited', creditedAt: { gte: since(30) } },
        _count: { _all: true },
      }),
      this.prisma.creatorVideo.groupBy({
        by: ['creatorId'],
        where: { creatorId: { in: ids }, status: 'live' },
        _count: { _all: true },
      }),
      placeRefs(
        this.prisma,
        rows.map((r) => r.homePincode),
      ),
    ]);
    const count = (list: { creatorId: string | null; _count: { _all: number } }[], id: string) =>
      list.find((g) => g.creatorId === id)?._count._all ?? 0;
    return rows.map((r) => ({
      id: r.userId,
      name: r.user.name,
      channelHandle: r.channelHandle,
      channelUrl: r.channelUrl,
      home: r.homePincode ? (homes.get(r.homePincode) ?? null) : null,
      status: r.status,
      approvedAt: r.approvedAt.toISOString(),
      code: r.codes[0]
        ? { id: r.codes[0].id, code: r.codes[0].code, status: r.codes[0].status }
        : null,
      points: r.points,
      signups7Days: count(week, r.userId),
      signups30Days: count(month, r.userId),
      liveReels: count(reels, r.userId),
    }));
  }

  private categories(ids: string[]) {
    return this.prisma.category.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
  }

  /** In-app notification and, when the user has one, an email. Never throws. */
  private async tell(userId: string, title: string, body: string, link: string): Promise<void> {
    await this.notifier.notify([{ userId, type: 'creator_update', title, body, link }]);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (user?.email) {
      await this.mail
        .send({ to: user.email, subject: title, text: `${body}\n\n— Adsapp` })
        .catch((error: unknown) => this.logger.warn(`Creator email failed: ${String(error)}`));
    }
  }
}
