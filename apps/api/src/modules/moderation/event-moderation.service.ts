import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type EventModerationAction,
  type EventModerationGroup,
  type EventModerationQueue,
  type EventModerationResult,
  type eventModerationResolveSchema,
  type moderationQueueQuerySchema,
  type ReportReason,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { ApprovalRequestsService } from '../approvals/approval-requests.service';
import type { RequestUser } from '../auth/decorators';
import { eventState } from '../local-events/local-events.mapper';
import { NotifierService } from '../notifications/notifier.service';
import { ModerationService } from './moderation.service';

type QueueQuery = z.output<typeof moderationQueueQuerySchema>;
type Resolve = z.output<typeof eventModerationResolveSchema>;

const DAY = 86_400_000;

const reportInclude = {
  reporter: { select: { id: true, name: true, canReport: true } },
} satisfies Prisma.ReportInclude;
type ReportRow = Prisma.ReportGetPayload<{ include: typeof reportInclude }>;

const eventInclude = {
  user: { select: { id: true, name: true, canPostEvents: true } },
} satisfies Prisma.LocalEventInclude;
type EventRow = Prisma.LocalEventGetPayload<{ include: typeof eventInclude }>;

const stateInvalid = (state: string, message: string) =>
  new AppError(ErrorCode.EVENT_STATE_INVALID, message, HttpStatus.CONFLICT, { state });

/** What each action does to the event: [allowed from, to]; dismiss changes nothing. */
const MOVES: Record<Exclude<EventModerationAction, 'dismiss'>, { from: string[]; to: string }> = {
  pause: { from: ['live'], to: 'paused' },
  restore: { from: ['paused'], to: 'live' },
  remove: { from: ['draft', 'live', 'paused'], to: 'removed' },
};

const POSTER_MESSAGE: Record<Exclude<EventModerationAction, 'dismiss'>, string> = {
  pause: 'Your event was paused by Adsapp',
  restore: 'Your event is live again',
  remove: 'Your event was removed by Adsapp',
};

/**
 * Event moderation (A-11b, rule 8). Reports never hide an event: each one
 * lands in this queue, most-reported first, and a manager or above decides.
 * Actions settle the event's open reports (or the ones picked):
 *  - dismiss: nothing wrong (repeat false reporters lose the report option);
 *  - pause: hidden until restored; the end date doesn't move, no refund;
 *  - restore: a paused event is live again, and its reports are dismissed;
 *  - remove: taken down for good, no refund.
 * With pause or remove, `blockPoster` also stops the poster posting events.
 * Support can only ask for a pause or removal (an approval request for the
 * super admin). Managers can act without any report too. The poster and the
 * reporters are told; everything is in the activity log.
 */
@Injectable()
export class EventModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly notifier: NotifierService,
    private readonly approvals: ApprovalRequestsService,
    private readonly moderation: ModerationService,
  ) {}

  async queue(q: QueueQuery): Promise<EventModerationQueue> {
    const since = new Date(Date.now() - 30 * DAY);
    const view: Prisma.ReportWhereInput =
      q.view === 'open'
        ? { status: 'open' }
        : { status: { not: 'open' }, handledAt: { gte: since } };
    // Ranked and paged in the database: one page of events, never every reported one.
    const grouped = await this.prisma.report.groupBy({
      by: ['targetId'],
      where: { targetType: 'event', ...view },
      _count: { _all: true },
      _max: { createdAt: true, handledAt: true },
      orderBy:
        q.view === 'handled'
          ? [{ _max: { handledAt: 'desc' } }, { targetId: 'asc' }]
          : [{ _count: { targetId: 'desc' } }, { _max: { createdAt: 'desc' } }, { targetId: 'asc' }],
      skip: (q.page - 1) * q.limit,
      take: q.limit + 1,
    });
    const nextPage = grouped.length > q.limit ? q.page + 1 : null;
    const counts = grouped.slice(0, q.limit);
    const events = await this.prisma.localEvent.findMany({
      where: { id: { in: counts.map((c) => c.targetId) } },
      include: eventInclude,
    });
    const byId = new Map(events.map((e) => [e.id, e]));
    const ordered = counts.filter((c) => byId.has(c.targetId));
    const reports = await this.prisma.report.findMany({
      where: { targetType: 'event', targetId: { in: ordered.map((c) => c.targetId) }, ...view },
      orderBy: { createdAt: 'desc' },
      include: reportInclude,
    });
    return {
      events: ordered.map((c) =>
        this.group(
          byId.get(c.targetId)!,
          reports.filter((r) => r.targetId === c.targetId),
        ),
      ),
      nextPage,
    };
  }

  async resolve(
    actor: RequestUser,
    eventId: string,
    input: Resolve,
    ip: string | null,
  ): Promise<EventModerationResult> {
    const event = await this.prisma.localEvent.findUnique({
      where: { id: eventId },
      select: { id: true, status: true, endsAt: true },
    });
    if (!event) throw new AppError(ErrorCode.NOT_FOUND, 'Event not found.', HttpStatus.NOT_FOUND);

    if (actor.role === 'support') {
      if (input.action !== 'pause' && input.action !== 'remove') {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Support can only ask for an event to be paused or removed.',
          HttpStatus.FORBIDDEN,
        );
      }
      const requested = await this.approvals.request(
        actor,
        {
          type: 'remove_content',
          targetType: 'event',
          targetId: eventId,
          payload: {
            action: input.action,
            note: input.note,
            blockPoster: input.blockPoster,
            reportIds: input.reportIds ?? [],
          },
          reason: input.note,
        },
        ip,
      );
      return { ...requested, reportsResolved: 0, eventState: eventState(event) };
    }

    const reports = await this.prisma.report.findMany({
      where: {
        targetType: 'event',
        targetId: eventId,
        status: 'open',
        ...(input.reportIds && { id: { in: input.reportIds } }),
      },
      select: { id: true, reporterId: true },
    });
    const title = await this.apply(actor.id, eventId, input.action, input.note, {
      blockPoster: input.blockPoster,
      ip,
      reports: reports.map((r) => r.id),
    });

    const dismissed = input.action === 'dismiss' || input.action === 'restore';
    await this.tellReporters(reports, title, dismissed, eventId);
    if (dismissed) {
      await this.moderation.checkFalseReporters(
        reports.map((r) => r.reporterId),
        actor.id,
      );
    }
    const after = await this.prisma.localEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: { status: true, endsAt: true },
    });
    return {
      status: 'done',
      approvalId: null,
      reportsResolved: reports.length,
      eventState: eventState(after),
    };
  }

  /**
   * Changes the event (also run when the super admin approves a support
   * request), settles the given open reports and logs it; tells the poster.
   * Returns the event title.
   */
  async apply(
    actorId: string,
    eventId: string,
    action: EventModerationAction,
    note: string,
    opts: { blockPoster?: boolean; ip?: string | null; reports?: string[] } = {},
  ): Promise<string> {
    const dismissed = action === 'dismiss' || action === 'restore';
    const now = new Date();
    const event = await this.prisma.$transaction(async (tx) => {
      const row = await tx.localEvent.findUnique({
        where: { id: eventId },
        select: { id: true, title: true, status: true, userId: true },
      });
      if (!row) throw new AppError(ErrorCode.NOT_FOUND, 'Event not found.', HttpStatus.NOT_FOUND);
      let to = row.status as string;
      if (action !== 'dismiss') {
        const move = MOVES[action];
        if (!move.from.includes(row.status)) {
          throw stateInvalid(row.status, `A ${row.status} event can't be ${action}d.`);
        }
        // Conditional, so a parallel change can't be overwritten.
        const { count } = await tx.localEvent.updateMany({
          where: { id: eventId, status: row.status },
          data: {
            status: move.to as 'live' | 'paused' | 'removed',
            statusReason: action === 'restore' ? null : note,
          },
        });
        if (count === 0) throw stateInvalid(row.status, 'The event changed meanwhile. Reload it.');
        to = move.to;
      }
      const block = opts.blockPoster === true && (action === 'pause' || action === 'remove');
      if (block) {
        await tx.user.update({ where: { id: row.userId }, data: { canPostEvents: false } });
      }
      if (opts.reports && opts.reports.length > 0) {
        await tx.report.updateMany({
          where: { id: { in: opts.reports }, status: 'open' },
          data: {
            status: dismissed ? 'dismissed' : 'actioned',
            handledById: actorId,
            handledAt: now,
            resolutionNote: note,
          },
        });
      }
      await logActivity(tx, {
        actorId,
        action: `event.${action}`,
        targetType: 'event',
        targetId: eventId,
        before: { status: row.status },
        after: { status: to, note, reports: opts.reports?.length ?? 0, blockPoster: block },
        ip: opts.ip ?? null,
      });
      return row;
    });

    if (action !== 'dismiss') {
      await this.notifier.notify([
        {
          userId: event.userId,
          type: 'event_update',
          title: POSTER_MESSAGE[action],
          body:
            action === 'restore'
              ? `"${event.title}" shows in the Events feed again.`
              : `"${event.title}": ${note} Contact support if you think this is a mistake.`,
          link: '/events/mine',
        },
      ]);
    }
    return event.title;
  }

  private async tellReporters(
    reports: { reporterId: string }[],
    title: string,
    dismissed: boolean,
    eventId: string,
  ): Promise<void> {
    const reporters = [...new Set(reports.map((r) => r.reporterId))];
    await this.notifier.notify(
      reporters.map((userId) => ({
        userId,
        type: 'report_outcome' as const,
        title: 'About your report',
        body: dismissed
          ? `We checked the event "${title}" and didn't find a problem. Thanks for telling us.`
          : `Thanks for your report: we took action on the event "${title}".`,
        link: dismissed ? `/events/${eventId}` : null,
      })),
    );
  }

  private group(event: EventRow, reports: ReportRow[]): EventModerationGroup {
    const open = reports.filter((r) => r.status === 'open');
    const reasons = new Map<ReportReason, number>();
    for (const r of reports) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
    const url = (k: string) => this.storage.media(k);
    return {
      event: {
        id: event.id,
        title: event.title,
        placeName: event.placeName,
        startsAt: event.startsAt.toISOString(),
        endsAt: event.endsAt.toISOString(),
        state: eventState(event),
        statusReason: event.statusReason,
        images: (event.images ?? []).map((k) => url(k)),
        likeCount: event.likeCount,
        poster: {
          id: event.user.id,
          name: event.user.name,
          canPostEvents: event.user.canPostEvents,
        },
      },
      openReports: open.length,
      reporters: new Set(open.map((r) => r.reporterId)).size,
      reasons: [...reasons].map(([reason, count]) => ({ reason, count })),
      lastReportAt: (reports[0]?.createdAt ?? new Date()).toISOString(),
      reports: reports.slice(0, 50).map((r) => ({
        id: r.id,
        targetType: r.targetType,
        targetId: r.targetId,
        targetTitle: event.title,
        reason: r.reason,
        note: r.note,
        photo: r.photo ? url(r.photo) : null,
        status: r.status,
        resolutionNote: r.resolutionNote,
        reporter: r.reporter,
        createdAt: r.createdAt.toISOString(),
        handledAt: r.handledAt?.toISOString() ?? null,
      })),
    };
  }
}
