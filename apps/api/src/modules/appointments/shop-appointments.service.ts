import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type addOfflineAppointmentSchema,
  APPOINTMENT_TRANSITIONS,
  appointmentsPackageActive,
  type AppointmentStatus,
  canMoveAppointment,
  type closeAppointmentSessionSchema,
  ErrorCode,
  indiaDate,
  indiaDateTime,
  type reopenAppointmentSessionSchema,
  type ShopAppointment,
  type ShopAppointmentDay,
  TOKEN_HOLDING_STATUSES,
  tokenLabel,
  UPCOMING_APPOINTMENT_STATUSES,
  type updateAppointmentStatusSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { type NotifyInput, NotifierService } from '../notifications/notifier.service';
import { AppointmentAvailabilityCache } from './appointment-availability';
import { dayOf, dbDate, freezeDay, issueToken } from './appointment-days';
import { formatDay, formatWindow, hhmm, toShopAppointment, windowOf } from './appointment.mapper';
import { loadAppointmentSettings, packageRequired } from './appointment-settings.service';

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

/**
 * The token board (S-22, S-23), for the owner and staff: a day's sessions
 * with their tokens, walk-ins and phone bookings (confirmed at once; past the
 * limit as extra tokens E1, E2 … when asked), approve or reject, done or
 * no-show once the session has started, cancel, and closing a session or the
 * whole day (its tokens are cancelled and the customers told).
 */
@Injectable()
export class ShopAppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
    private readonly availabilityCache: AppointmentAvailabilityCache,
  ) {}

  async day(
    shopId: string,
    date: string | undefined,
    now = new Date(),
  ): Promise<ShopAppointmentDay> {
    const day = date ?? indiaDate(now);
    const settings = await loadAppointmentSettings(this.prisma, shopId);
    const sessions = await dayOf(this.prisma, shopId, day, settings.schedule);
    const ids = sessions.map((s) => s.id).filter((id): id is string => id !== null);
    const [appointments, pending] = await Promise.all([
      ids.length
        ? this.prisma.appointment.findMany({
            where: { sessionId: { in: ids } },
            orderBy: [{ isExtra: 'asc' }, { tokenNumber: 'asc' }, { createdAt: 'asc' }],
          })
        : Promise.resolve([]),
      this.prisma.appointment.count({ where: { shopId, status: 'pending' } }),
    ]);
    return {
      date: day,
      pending,
      sessions: sessions.map((s) => {
        const mine = appointments.filter((a) => a.sessionId === s.id);
        const held = mine.filter(
          (a) => !a.isExtra && TOKEN_HOLDING_STATUSES.includes(a.status),
        ).length;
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
      }),
    };
  }

  /** A walk-in or phone booking: confirmed at once; `extra` gives E1, E2 … when full. */
  async addOffline(
    shopId: string,
    actorId: string,
    input: AddOffline,
    now = new Date(),
  ): Promise<ShopAppointment> {
    if (input.date < indiaDate(now)) throw pastDay();
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { appointmentsUntil: true },
    });
    if (!appointmentsPackageActive(shop, now)) throw packageRequired();
    const settings = await loadAppointmentSettings(this.prisma, shopId);
    const created = await this.prisma
      .$transaction(async (tx) => {
        const token = await issueToken(tx, {
          shopId,
          date: input.date,
          sessionStart: input.sessionStart,
          schedule: settings.schedule,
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
    shopId: string,
    actorId: string,
    id: string,
    input: Move,
    now = new Date(),
  ): Promise<ShopAppointment> {
    const to = input.status;
    const reason = input.reason ?? null;
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.appointment.findFirst({
        where: { id, shopId },
        include: { session: { select: { startsAt: true } } },
      });
      if (!current) throw notFound();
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
      return tx.appointment.findUniqueOrThrow({
        where: { id },
        include: {
          session: { select: { startsAt: true, endsAt: true } },
          shop: { select: { name: true } },
        },
      });
    });

    await this.availabilityCache.forget(shopId);
    const title = CUSTOMER_TITLE[to];
    if (title && result.userId) {
      await this.notifier.notify([customerMessage(result, title, reason)]);
    }
    return toShopAppointment(result, result.session, now);
  }

  /** Closes one session or the whole day: tokens in it are cancelled and the customers told. */
  async close(
    shopId: string,
    actorId: string,
    input: Close,
    now = new Date(),
  ): Promise<ShopAppointmentDay> {
    if (input.date < indiaDate(now)) throw pastDay();
    const settings = await loadAppointmentSettings(this.prisma, shopId);
    const cancelled = await this.prisma.$transaction(async (tx) => {
      await freezeDay(tx, shopId, input.date, settings.schedule);
      const targets = await this.targets(tx, shopId, input.date, input.sessionStart);
      const open = targets.filter((s) => !s.closedAt).map((s) => s.id);
      if (open.length === 0) return [];
      await tx.appointmentSession.updateMany({
        where: { id: { in: open } },
        data: { closedAt: now, closedReason: input.reason },
      });
      const affected = await tx.appointment.findMany({
        where: { sessionId: { in: open }, status: { in: [...UPCOMING_APPOINTMENT_STATUSES] } },
        include: {
          session: { select: { startsAt: true, endsAt: true } },
          shop: { select: { name: true } },
        },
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
          date: input.date,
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
    return this.day(shopId, input.date, now);
  }

  /** Opens a closed session (or day) again; tokens cancelled by the closing stay cancelled. */
  async reopen(shopId: string, input: Reopen, now = new Date()): Promise<ShopAppointmentDay> {
    if (input.date < indiaDate(now)) throw pastDay();
    await this.prisma.$transaction(async (tx) => {
      const targets = await this.targets(tx, shopId, input.date, input.sessionStart);
      await tx.appointmentSession.updateMany({
        where: { id: { in: targets.map((s) => s.id) } },
        data: { closedAt: null, closedReason: null },
      });
    });
    await this.availabilityCache.forget(shopId);
    return this.day(shopId, input.date, now);
  }

  private async targets(
    tx: Prisma.TransactionClient,
    shopId: string,
    date: string,
    sessionStart: string | undefined,
  ) {
    const sessions = await tx.appointmentSession.findMany({
      where: {
        shopId,
        date: dbDate(date),
        ...(sessionStart && { startsAt: indiaDateTime(date, sessionStart) }),
      },
    });
    if (sessionStart && sessions.length === 0) {
      throw new AppError(
        ErrorCode.SESSION_UNAVAILABLE,
        'There is no session at that time on that day.',
        HttpStatus.NOT_FOUND,
        { reason: 'no_session' },
      );
    }
    return sessions;
  }
}

type MessageRow = Prisma.AppointmentGetPayload<{
  include: {
    session: { select: { startsAt: true; endsAt: true } };
    shop: { select: { name: true } };
  };
}>;

export function customerMessage(a: MessageRow, what: string, reason: string | null): NotifyInput {
  const label = tokenLabel({ number: a.tokenNumber, isExtra: a.isExtra });
  const w = windowOf(a, a.session);
  const when = `${formatDay(a.session.startsAt)}, ${formatWindow(w.from, w.to)}`;
  return {
    userId: a.userId!,
    type: 'appointment_update',
    shopId: a.shopId,
    appointmentId: a.id,
    title: `Token ${label} ${what}`,
    body: reason ? `${a.shop.name}: ${reason}` : `${a.shop.name} · ${when}`,
    link: `/appointments/${a.id}`,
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
