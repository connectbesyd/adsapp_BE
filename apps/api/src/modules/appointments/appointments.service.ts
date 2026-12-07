import { HttpStatus, Injectable } from '@nestjs/common';
import {
  addDaysToDate,
  APPOINTMENT_LIMITS,
  type AppointmentAvailability,
  appointmentsAccess,
  bookingWindowEnd,
  type bookAppointmentSchema,
  type cancelAppointmentSchema,
  type CustomerAppointment,
  type CustomerAppointmentPage,
  type customerAppointmentQuerySchema,
  ErrorCode,
  indiaDate,
  tokenLabel,
  UPCOMING_APPOINTMENT_STATUSES,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { AppointmentAvailabilityCache, windowDays } from './appointment-availability';
import { dbDate, issueToken } from './appointment-days';
import {
  customerAppointmentInclude,
  formatDay,
  formatTime,
  formatWindow,
  toCustomerAppointment,
} from './appointment.mapper';
import { loadAppointmentSettings } from './appointment-settings.service';

type Book = z.output<typeof bookAppointmentSchema>;
type ListQuery = z.output<typeof customerAppointmentQuerySchema>;
type Cancel = z.output<typeof cancelAppointmentSchema>;

const notFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Appointment not found.', HttpStatus.NOT_FOUND);

/**
 * Appointments from the customer's side (U-35 – U-37). Anyone can see a
 * shop's sessions and tokens left; booking needs a login. The customer picks
 * a session, gives the name and phone of whoever is coming, and gets the
 * lowest free token with a time window (never the exact time). Confirmed at
 * once when the shop auto-approves, otherwise waiting for the shop. At most
 * 2 active tokens per shop per day. Cancel until the token's time.
 */
@Injectable()
export class AppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly notifier: NotifierService,
    private readonly availabilityCache: AppointmentAvailabilityCache,
  ) {}

  /** Sessions with tokens left for one day, the days that can be booked and "open till". */
  async availability(
    slug: string,
    date: string | undefined,
    ip: string | null,
    now = new Date(),
  ): Promise<AppointmentAvailability> {
    await this.rateLimit.consumePerIp('appointments-lookup', ip, {
      limit: APPOINTMENT_LIMITS.LOOKUPS_PER_MINUTE,
      windowSeconds: 60,
    });
    const shop = await this.prisma.shop.findFirst({
      where: { slug, status: 'live' },
      select: { id: true, name: true, slug: true, status: true, appointmentsUntil: true },
    });
    if (!shop) throw new AppError(ErrorCode.NOT_FOUND, 'Shop not found.', HttpStatus.NOT_FOUND);
    const settings = await loadAppointmentSettings(this.prisma, shop.id);
    const access = appointmentsAccess(shop, settings, now);
    const today = indiaDate(now);
    const day = date ?? today;
    const closed: AppointmentAvailability = {
      shop: { id: shop.id, name: shop.name, slug: shop.slug },
      open: false,
      reason: access.reason,
      openTill: null,
      days: [],
      date: day,
      sessions: [],
    };
    if (!access.open) return closed;

    const end = bookingWindowEnd(settings.windowMode, settings.daysAhead, now);
    const dates: string[] = [];
    for (let d = today; d <= end; d = addDaysToDate(d, 1)) dates.push(d);
    // The whole window in two queries (or none, from the cache); never one per day (N1).
    const window = await this.availabilityCache.window(shop.id, today, end);
    const days = windowDays(window, dates, settings.schedule, now);
    const withSessions = days.filter((d) => d.sessions.some((s) => s.state !== 'closed'));
    return {
      ...closed,
      open: true,
      reason: null,
      openTill: withSessions.at(-1)?.date ?? null,
      days: days.map((d) => ({
        date: d.date,
        bookable: d.sessions.some((s) => s.state === 'open'),
      })),
      sessions: days.find((d) => d.date === day)?.sessions ?? [],
    };
  }

  async book(userId: string, input: Book, now = new Date()): Promise<CustomerAppointment> {
    await this.rateLimit.consume(
      `appointments:${userId}`,
      APPOINTMENT_LIMITS.BOOKINGS_PER_HOUR,
      3600,
      `You can make up to ${APPOINTMENT_LIMITS.BOOKINGS_PER_HOUR} bookings an hour.`,
    );
    const shop = await this.prisma.shop.findUnique({
      where: { id: input.shopId },
      select: {
        id: true,
        name: true,
        status: true,
        ownerId: true,
        appointmentsUntil: true,
        staff: { select: { userId: true, disabledAt: true } },
      },
    });
    if (!shop) throw new AppError(ErrorCode.NOT_FOUND, 'Shop not found.', HttpStatus.NOT_FOUND);
    if (shop.ownerId === userId || shop.staff.some((s) => s.userId === userId)) {
      throw new AppError(
        ErrorCode.OWN_SHOP_APPOINTMENT,
        "You can't book a token at your own shop. Add it from the token board instead.",
        HttpStatus.FORBIDDEN,
      );
    }
    const settings = await loadAppointmentSettings(this.prisma, shop.id);
    const access = appointmentsAccess(shop, settings, now);
    if (!access.open) {
      throw new AppError(
        ErrorCode.APPOINTMENTS_UNAVAILABLE,
        `${shop.name} isn't taking bookings right now.`,
        HttpStatus.CONFLICT,
        { reason: access.reason },
      );
    }
    const today = indiaDate(now);
    if (
      input.date < today ||
      input.date > bookingWindowEnd(settings.windowMode, settings.daysAhead, now)
    ) {
      throw new AppError(
        ErrorCode.SESSION_UNAVAILABLE,
        "Bookings aren't open for that day.",
        HttpStatus.CONFLICT,
        { reason: 'outside_window' },
      );
    }

    const status = settings.autoApprove ? 'confirmed' : 'pending';
    const created = await this.prisma
      .$transaction(async (tx) => {
        // One booking at a time per customer and shop (any day), so neither
        // the per-day nor the all-days limit can be raced.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${userId}:${shop.id}`}, 0))`;
        const held = { userId, shopId: shop.id, status: { in: [...UPCOMING_APPOINTMENT_STATUSES] } };
        const onDay = await tx.appointment.count({
          where: { ...held, session: { date: dbDate(input.date) } },
        });
        if (onDay >= APPOINTMENT_LIMITS.PER_USER_PER_SHOP_PER_DAY) {
          throw new AppError(
            ErrorCode.APPOINTMENT_LIMIT,
            `You can hold up to ${APPOINTMENT_LIMITS.PER_USER_PER_SHOP_PER_DAY} tokens at ${shop.name} on one day.`,
            HttpStatus.CONFLICT,
            { limit: APPOINTMENT_LIMITS.PER_USER_PER_SHOP_PER_DAY, scope: 'day' },
          );
        }
        const upcoming = await tx.appointment.count({
          where: { ...held, expectedAt: { gt: now } },
        });
        if (upcoming >= APPOINTMENT_LIMITS.UPCOMING_PER_USER_PER_SHOP) {
          throw new AppError(
            ErrorCode.APPOINTMENT_LIMIT,
            `You can hold up to ${APPOINTMENT_LIMITS.UPCOMING_PER_USER_PER_SHOP} upcoming tokens at ${shop.name}. Cancel one or wait until it's used to book another.`,
            HttpStatus.CONFLICT,
            { limit: APPOINTMENT_LIMITS.UPCOMING_PER_USER_PER_SHOP, scope: 'shop' },
          );
        }
        const token = await issueToken(tx, {
          shopId: shop.id,
          date: input.date,
          sessionStart: input.sessionStart,
          schedule: settings.schedule,
          now,
          allowExtra: false,
          shopSide: false,
        });
        return tx.appointment.create({
          data: {
            shopId: shop.id,
            sessionId: token.session.id,
            userId,
            tokenNumber: token.tokenNumber,
            isExtra: false,
            expectedAt: token.expectedAt,
            customerName: input.name,
            customerPhone: input.phone,
            source: 'online',
            status,
            createdById: userId,
            ...(status === 'confirmed' && { decidedAt: now }),
          },
          include: customerAppointmentInclude,
        });
      })
      .catch(tokenRace);
    await this.availabilityCache.forget(shop.id);

    const view = toCustomerAppointment(created, now);
    const label = tokenLabel({ number: created.tokenNumber, isExtra: false });
    const when = `${formatDay(created.session.startsAt)}, ${formatWindow(
      new Date(view.window.from),
      new Date(view.window.to),
    )}`;
    const staff = shop.staff.filter((s) => !s.disabledAt).map((s) => s.userId);
    await this.notifier.notify([
      ...[shop.ownerId, ...staff].map((recipient) => ({
        userId: recipient,
        type: 'new_appointment' as const,
        shopId: shop.id,
        appointmentId: created.id,
        title: `New booking ${label}${status === 'pending' ? ' · approve it' : ''}`,
        body: `${created.customerName} · ${formatDay(created.session.startsAt)}, ${formatTime(created.session.startsAt)} session`,
        link: `/shop/appointments?date=${input.date}`,
      })),
      {
        userId,
        type: 'appointment_update' as const,
        shopId: shop.id,
        appointmentId: created.id,
        title: status === 'confirmed' ? `Token ${label} confirmed` : `Token ${label} booked`,
        body:
          status === 'confirmed'
            ? `${shop.name} · ${when}`
            : `${shop.name} will confirm it. ${when}`,
        link: `/appointments/${created.id}`,
      },
    ]);
    return view;
  }

  async list(userId: string, q: ListQuery, now = new Date()): Promise<CustomerAppointmentPage> {
    const today = dbDate(indiaDate(now));
    const upcoming = q.when === 'upcoming';
    const where: Prisma.AppointmentWhereInput = upcoming
      ? {
          userId,
          status: { in: [...UPCOMING_APPOINTMENT_STATUSES] },
          session: { date: { gte: today } },
        }
      : {
          userId,
          OR: [
            { status: { notIn: [...UPCOMING_APPOINTMENT_STATUSES] } },
            { session: { date: { lt: today } } },
          ],
        };
    const rows = await this.prisma.appointment.findMany({
      where,
      orderBy: [{ expectedAt: upcoming ? 'asc' : 'desc' }, { id: 'asc' }],
      take: q.limit + 1,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
      include: customerAppointmentInclude,
    });
    const page = rows.slice(0, q.limit);
    return {
      appointments: page.map((a) => toCustomerAppointment(a, now)),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  async get(userId: string, id: string, now = new Date()): Promise<CustomerAppointment> {
    const row = await this.prisma.appointment.findFirst({
      where: { id, userId },
      include: customerAppointmentInclude,
    });
    if (!row) throw notFound();
    return toCustomerAppointment(row, now);
  }

  /** Until the token's time; one conditional update, so a parallel move can't be overwritten. */
  async cancel(
    userId: string,
    id: string,
    input: Cancel,
    now = new Date(),
  ): Promise<CustomerAppointment> {
    const row = await this.prisma.appointment.findFirst({
      where: { id, userId },
      select: { status: true, shopId: true },
    });
    if (!row) throw notFound();
    const { count } = await this.prisma.appointment.updateMany({
      where: {
        id,
        userId,
        status: { in: [...UPCOMING_APPOINTMENT_STATUSES] },
        expectedAt: { gt: now },
      },
      data: {
        status: 'cancelled',
        cancelledBy: 'customer',
        statusReason: input.reason ?? null,
      },
    });
    if (count === 0) {
      throw new AppError(
        ErrorCode.APPOINTMENT_STATE_INVALID,
        'This booking can no longer be cancelled.',
        HttpStatus.CONFLICT,
        { status: row.status, allowed: [] },
      );
    }
    await this.availabilityCache.forget(row.shopId);
    const a = await this.prisma.appointment.findUniqueOrThrow({
      where: { id },
      include: {
        ...customerAppointmentInclude,
        shop: {
          select: {
            id: true,
            name: true,
            slug: true,
            whatsapp: true,
            ownerId: true,
            staff: { where: { disabledAt: null }, select: { userId: true } },
          },
        },
      },
    });
    const label = tokenLabel({ number: a.tokenNumber, isExtra: a.isExtra });
    await this.notifier.notify(
      [a.shop.ownerId, ...a.shop.staff.map((s) => s.userId)].map((recipient) => ({
        userId: recipient,
        type: 'appointment_update' as const,
        shopId: a.shopId,
        appointmentId: a.id,
        title: `Token ${label} cancelled`,
        body: `${a.customerName} cancelled${input.reason ? `: ${input.reason}` : '.'} ${formatDay(a.session.startsAt)}`,
        link: `/shop/appointments?date=${indiaDate(a.session.startsAt)}`,
      })),
    );
    const { ownerId: _o, staff: _s, ...shop } = a.shop;
    return toCustomerAppointment({ ...a, shop }, now);
  }
}

/** The partial unique index caught two bookings for one number: say it's taken. */
function tokenRace(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw new AppError(
      ErrorCode.SESSION_FULL,
      'That token was just taken. Try again.',
      HttpStatus.CONFLICT,
      { canAddExtra: false },
    );
  }
  throw error;
}
