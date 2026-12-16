import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type addOfflineAppointmentSchema,
  addDaysToDate,
  APPOINTMENT_TRANSITIONS,
  type AppointmentStatus,
  canMoveAppointment,
  type closeAppointmentSessionSchema,
  ErrorCode,
  indiaDate,
  indiaDateTime,
  type reopenAppointmentSessionSchema,
  type ShopAppointment,
  type ShopAppointmentDay,
  type ShopAppointmentSession,
  TOKEN_HOLDING_STATUSES,
  UPCOMING_APPOINTMENT_STATUSES,
  type updateAppointmentStatusSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { type Appointment, Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { AppointmentAvailabilityCache } from './appointment-availability';
import { type DaySession, daysOf, dbDate, freezeDays, issueToken } from './appointment-days';
import {
  customerMessage,
  hhmm,
  messageInclude,
  toShopAppointment,
} from './appointment.mapper';
import {
  handledQueue,
  handledQueueIds,
  handles,
  type LoadedQueue,
  loadQueues,
  queueNotFound,
  type QueueViewer,
} from './appointment-queues';
import { assertAppointmentsPackage } from './appointment-settings.service';

type AddOffline = z.output<typeof addOfflineAppointmentSchema>;
type Move = z.output<typeof updateAppointmentStatusSchema>;
type Close = z.output<typeof closeAppointmentSessionSchema>;
type Reopen = z.output<typeof reopenAppointmentSessionSchema>;

const notFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Appointment not found.', HttpStatus.NOT_FOUND);

const pastDay = () =>
  new AppError(ErrorCode.SESSION_UNAVAILABLE, 'That day is over.', HttpStatus.CONFLICT, {
    reason: 'past',
  });

/** What the customer is told when the shop moves a booking. */
const CUSTOMER_TITLE: Partial<Record<AppointmentStatus, string>> = {
  confirmed: 'confirmed',
  rejected: 'not accepted',
  cancelled: 'cancelled',
};

const plan = (q: LoadedQueue, shopId: string) => ({ id: q.id, shopId, schedule: q.schedule });

/** `from` … `to` (India dates, both included). */
function dateRange(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let d = from; d <= to; d = addDaysToDate(d, 1)) dates.push(d);
  return dates;
}

/**
 * The token board (S-22, S-23), for the owner and staff, per queue (doctor,
 * chair, bay): a day's sessions with their tokens, walk-ins and phone
 * bookings (confirmed at once; past the limit as extra tokens E1, E2 … when
 * asked), approve or reject, done or no-show once the session has started,
 * cancel, and closing a session, a day or several days (a doctor's leave):
 * its tokens are cancelled and the customers told. A staff login on some
 * queues sees and changes only those (`handledQueueIds`).
 */
@Injectable()
export class ShopAppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
    private readonly availabilityCache: AppointmentAvailabilityCache,
  ) {}

  async day(
    viewer: QueueViewer,
    q: { date?: string; queueId?: string },
    now = new Date(),
  ): Promise<ShopAppointmentDay> {
    const day = q.date ?? indiaDate(now);
    const [handled, queues] = await this.shownQueues(viewer, q.queueId);
    const byQueue = await daysOf(
      this.prisma,
      queues.map((x) => plan(x, viewer.shopId)),
      day,
    );
    const ids = [...byQueue.values()]
      .flat()
      .map((s) => s.id)
      .filter((id): id is string => id !== null);
    // The badge counts the queues shown; the whole shop when the login handles all of them.
    const scoped = handled !== null || q.queueId !== undefined;
    const [appointments, pending] = await Promise.all([
      ids.length
        ? this.prisma.appointment.findMany({
            where: { sessionId: { in: ids } },
            orderBy: [{ isExtra: 'asc' }, { tokenNumber: 'asc' }, { createdAt: 'asc' }],
          })
        : Promise.resolve([]),
      this.prisma.appointment.count({
        where: {
          shopId: viewer.shopId,
          status: 'pending',
          ...(scoped && { session: { queueId: { in: queues.map((x) => x.id) } } }),
        },
      }),
    ]);
    return {
      date: day,
      pending,
      queues: queues.map((x) => ({
        id: x.id,
        name: x.name,
        subtitle: x.subtitle,
        active: x.active,
        overLimit: x.disabledAt !== null,
        sessions: (byQueue.get(x.id) ?? []).map((s) => boardSession(s, appointments, now)),
      })),
    };
  }

  /** A walk-in or phone booking: confirmed at once; `extra` gives E1, E2 … when full. */
  async addOffline(
    viewer: QueueViewer,
    input: AddOffline,
    now = new Date(),
  ): Promise<ShopAppointment> {
    const { shopId, userId: actorId } = viewer;
    if (input.date < indiaDate(now)) throw pastDay();
    await assertAppointmentsPackage(this.prisma, shopId, now);
    const queue = await handledQueue(this.prisma, viewer, input.queueId);
    const created = await this.prisma
      .$transaction(async (tx) => {
        const token = await issueToken(tx, {
          queue: plan(queue, shopId),
          date: input.date,
          sessionStart: input.sessionStart,
          now,
          allowExtra: input.extra,
          shopSide: true,
        });
        const a = await tx.appointment.create({
          data: {
            shopId,
            sessionId: token.session.id,
            tokenNumber: token.tokenNumber,
            isExtra: token.isExtra,
            expectedAt: token.expectedAt,
            customerName: input.name,
            customerPhone: input.phone ?? null,
            source: 'offline',
            status: 'confirmed',
            createdById: actorId,
            decidedById: actorId,
            decidedAt: now,
          },
        });
        return { a, session: token.session };
      })
      .catch(tokenTaken);
    await this.availabilityCache.forget(shopId);
    return toShopAppointment(created.a, created.session, now);
  }

  async move(
    viewer: QueueViewer,
    id: string,
    input: Move,
    now = new Date(),
  ): Promise<ShopAppointment> {
    const { shopId, userId: actorId } = viewer;
    const to = input.status;
    const reason = input.reason ?? null;
    const handled = await handledQueueIds(this.prisma, viewer);
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.appointment.findFirst({
        where: { id, shopId },
        include: { session: { select: { startsAt: true, queueId: true } } },
      });
      if (!current || !handles(handled, current.session.queueId)) throw notFound();
      const early = (to === 'completed' || to === 'no_show') && current.session.startsAt > now;
      if (!canMoveAppointment(current.status, to) || early) {
        throw new AppError(
          ErrorCode.APPOINTMENT_STATE_INVALID,
          early
            ? 'Mark done or no-show once the session has started.'
            : `A ${current.status.replace('_', '-')} booking can't be marked ${to.replace('_', '-')}.`,
          HttpStatus.CONFLICT,
          { status: current.status, allowed: APPOINTMENT_TRANSITIONS[current.status] },
        );
      }
      // Conditional: a tap on another device can't move it twice.
      const { count } = await tx.appointment.updateMany({
        where: { id, shopId, status: current.status },
        data: {
          status: to,
          decidedById: actorId,
          decidedAt: now,
          ...((to === 'rejected' || to === 'cancelled') && { statusReason: reason }),
          ...(to === 'cancelled' && { cancelledBy: 'shop' as const }),
        },
      });
      if (count === 0) {
        throw new AppError(
          ErrorCode.APPOINTMENT_STATE_INVALID,
          'The booking changed meanwhile. Reload it.',
          HttpStatus.CONFLICT,
          { status: current.status, allowed: [] },
        );
      }
      await logActivity(tx, {
        actorId,
        action: 'appointment.status',
        targetType: 'appointment',
        targetId: id,
        before: { status: current.status },
        after: { status: to, ...(reason && { reason }) },
      });
      return tx.appointment.findUniqueOrThrow({ where: { id }, include: messageInclude });
    });

    await this.availabilityCache.forget(shopId);
    const title = CUSTOMER_TITLE[to];
    if (title && result.userId) {
      await this.notifier.notify([customerMessage(result, title, reason)]);
    }
    return toShopAppointment(result, result.session, now);
  }

  /**
   * Closes one session, a day or the days `date` … `toDate`, of one queue or
   * every queue the login handles: tokens in them are cancelled and the
   * customers told. Days not booked yet are saved first, so the closure holds
   * whatever the schedule says later.
   */
  async close(viewer: QueueViewer, input: Close, now = new Date()): Promise<ShopAppointmentDay> {
    const { shopId, userId: actorId } = viewer;
    if (input.date < indiaDate(now)) throw pastDay();
    const [, queues] = await this.shownQueues(viewer, input.queueId);
    const dates = dateRange(input.date, input.toDate ?? input.date);
    const cancelled = await this.prisma.$transaction(async (tx) => {
      for (const q of queues) await freezeDays(tx, plan(q, shopId), dates);
      const targets = await targetSessions(tx, queues, input);
      const open = targets.filter((s) => !s.closedAt).map((s) => s.id);
      if (open.length === 0) return [];
      await tx.appointmentSession.updateMany({
        where: { id: { in: open } },
        data: { closedAt: now, closedReason: input.reason },
      });
      const affected = await tx.appointment.findMany({
        where: { sessionId: { in: open }, status: { in: [...UPCOMING_APPOINTMENT_STATUSES] } },
        include: messageInclude,
      });
      await tx.appointment.updateMany({
        where: { id: { in: affected.map((a) => a.id) } },
        data: {
          status: 'cancelled',
          cancelledBy: 'shop',
          statusReason: input.reason,
          decidedById: actorId,
          decidedAt: now,
        },
      });
      await logActivity(tx, {
        actorId,
        action: 'appointment.close',
        targetType: 'shop',
        targetId: shopId,
        after: {
          queue: input.queueId ?? 'all',
          date: input.date,
          ...(input.toDate && { toDate: input.toDate }),
          session: input.sessionStart ?? 'all',
          reason: input.reason,
          cancelled: affected.length,
        },
      });
      return affected;
    });
    await this.availabilityCache.forget(shopId);
    await this.notifier.notify(
      cancelled.filter((a) => a.userId).map((a) => customerMessage(a, 'cancelled', input.reason)),
    );
    return this.day(viewer, { date: input.date, queueId: input.queueId }, now);
  }

  /** Opens closed sessions or days again; tokens cancelled by the closing stay cancelled. */
  async reopen(viewer: QueueViewer, input: Reopen, now = new Date()): Promise<ShopAppointmentDay> {
    if (input.date < indiaDate(now)) throw pastDay();
    const [, queues] = await this.shownQueues(viewer, input.queueId);
    await this.prisma.$transaction(async (tx) => {
      const targets = await targetSessions(tx, queues, input);
      await tx.appointmentSession.updateMany({
        where: { id: { in: targets.map((s) => s.id) } },
        data: { closedAt: null, closedReason: null },
      });
    });
    await this.availabilityCache.forget(viewer.shopId);
    return this.day(viewer, { date: input.date, queueId: input.queueId }, now);
  }

  /** The queues the login handles, or just `queueId` (NOT_FOUND if it doesn't handle it). */
  private async shownQueues(
    viewer: QueueViewer,
    queueId: string | undefined,
  ): Promise<[string[] | null, LoadedQueue[]]> {
    const [handled, all] = await Promise.all([
      handledQueueIds(this.prisma, viewer),
      loadQueues(this.prisma, viewer.shopId),
    ]);
    const shown = all.filter((q) => handles(handled, q.id) && (!queueId || q.id === queueId));
    if (queueId && shown.length === 0) throw queueNotFound();
    return [handled, shown];
  }
}

/** The saved sessions a close or reopen covers. */
async function targetSessions(
  tx: Prisma.TransactionClient,
  queues: readonly LoadedQueue[],
  r: { date: string; toDate?: string; sessionStart?: string },
) {
  const sessions = await tx.appointmentSession.findMany({
    where: {
      queueId: { in: queues.map((q) => q.id) },
      date: { gte: dbDate(r.date), lte: dbDate(r.toDate ?? r.date) },
      ...(r.sessionStart && { startsAt: indiaDateTime(r.date, r.sessionStart) }),
    },
  });
  if (r.sessionStart && sessions.length === 0) {
    throw new AppError(
      ErrorCode.SESSION_UNAVAILABLE,
      'There is no session at that time on that day.',
      HttpStatus.NOT_FOUND,
      { reason: 'no_session' },
    );
  }
  return sessions;
}

function boardSession(
  s: DaySession,
  appointments: readonly Appointment[],
  now: Date,
): ShopAppointmentSession {
  const mine = appointments.filter((a) => a.sessionId === s.id);
  const held = mine.filter((a) => !a.isExtra && TOKEN_HOLDING_STATUSES.includes(a.status)).length;
  return {
    start: hhmm(s.startsAt),
    end: hhmm(s.endsAt),
    minutes: s.minutes,
    firstToken: s.firstToken,
    lastToken: s.firstToken + s.tokenCount - 1,
    tokensLeft: Math.max(s.tokenCount - held, 0),
    closed: !!s.closedAt,
    closedReason: s.closedReason,
    appointments: mine.map((a) => toShopAppointment(a, s, now)),
  };
}

function tokenTaken(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw new AppError(
      ErrorCode.SESSION_FULL,
      'That token was just taken. Try again.',
      HttpStatus.CONFLICT,
      { canAddExtra: true },
    );
  }
  throw error;
}
