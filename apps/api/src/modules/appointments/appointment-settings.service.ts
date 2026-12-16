import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AppointmentQueue,
  type AppointmentSettings,
  appointmentsAccess,
  appointmentsPackageActive,
  ErrorCode,
  indiaDate,
  queueBookable,
  scheduleHasSessions,
  type updateAppointmentSettingsSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { shopPackage } from '../billing/shop-package';
import { dbDate } from './appointment-days';
import {
  bookableQueues,
  handledQueueIds,
  handles,
  type LoadedQueue,
  loadQueues,
  type QueueViewer,
} from './appointment-queues';

type UpdateSettings = z.output<typeof updateAppointmentSettingsSchema>;

export interface LoadedSettings {
  enabled: boolean;
  autoApprove: boolean;
  windowMode: 'days' | 'month_end';
  daysAhead: number;
}

export const DEFAULT_APPOINTMENT_SETTINGS: LoadedSettings = {
  enabled: false,
  autoApprove: true,
  windowMode: 'days',
  daysAhead: 7,
};

/** The shop's settings, or the defaults before it saved any. */
export async function loadAppointmentSettings(
  db: Pick<Prisma.TransactionClient, 'appointmentSettings'>,
  shopId: string,
): Promise<LoadedSettings> {
  const row = await db.appointmentSettings.findUnique({ where: { shopId } });
  if (!row) return DEFAULT_APPOINTMENT_SETTINGS;
  return {
    enabled: row.enabled,
    autoApprove: row.autoApprove,
    windowMode: row.windowMode,
    daysAhead: row.daysAhead,
  };
}

export function packageRequired(): AppError {
  return new AppError(
    ErrorCode.APPOINTMENTS_UNAVAILABLE,
    'Appointments open once your package includes Appointments.',
    HttpStatus.FORBIDDEN,
    { reason: 'package' },
  );
}

/** Throws unless the shop's package includes Appointments and is paid. */
export async function assertAppointmentsPackage(
  db: Pick<Prisma.TransactionClient, 'shop'>,
  shopId: string,
  now = new Date(),
): Promise<void> {
  const shop = await db.shop.findUniqueOrThrow({
    where: { id: shopId },
    select: { appointmentsUntil: true },
  });
  if (!appointmentsPackageActive(shop, now)) throw packageRequired();
}

/**
 * Booking settings (S-21). The owner switches bookings on and off, picks
 * auto-approve or approving each booking, and how far ahead customers can
 * book; the queues (doctors, chairs, bays) and their weekly sessions are in
 * AppointmentQueuesService. Saving needs a package that includes
 * Appointments; when it ends the settings are kept but bookings stop.
 * Staff on some queues see only those queues.
 */
@Injectable()
export class AppointmentSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(viewer: QueueViewer, now = new Date()): Promise<AppointmentSettings> {
    const { shopId } = viewer;
    const [shop, settings, queues, handled, pkg] = await Promise.all([
      this.prisma.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { status: true, appointmentsUntil: true },
      }),
      loadAppointmentSettings(this.prisma, shopId),
      loadQueues(this.prisma, shopId),
      handledQueueIds(this.prisma, viewer),
      shopPackage(this.prisma, shopId),
    ]);
    const shown = queues.filter((q) => handles(handled, q.id));
    const ids = shown.map((q) => q.id);
    const [links, frozen] = ids.length
      ? await Promise.all([
          this.prisma.appointmentQueueStaff.findMany({
            where: { queueId: { in: ids } },
            select: { queueId: true, staffId: true },
          }),
          this.prisma.appointmentSession.findMany({
            where: { queueId: { in: ids }, date: { gte: dbDate(indiaDate(now)) } },
            select: { queueId: true, date: true },
            distinct: ['queueId', 'date'],
            orderBy: { date: 'asc' },
          }),
        ])
      : [[], []];

    const access = appointmentsAccess(shop, settings, bookableQueues(queues), now);
    // Package, shop and switch all fine: then only the queue itself decides.
    const shopOpen = access.open || access.reason === 'no_sessions';
    return {
      ...settings,
      open: access.open,
      reason: access.reason,
      packageActiveUntil: appointmentsPackageActive(shop, now)
        ? shop.appointmentsUntil!.toISOString()
        : null,
      queueLimit: pkg.maxAppointmentQueues,
      queues: shown.map((q) =>
        toQueueView(q, {
          open: shopOpen && queueBookable(q) && scheduleHasSessions(q.schedule),
          staffIds: links.filter((l) => l.queueId === q.id).map((l) => l.staffId),
          frozenDates: frozen
            .filter((f) => f.queueId === q.id)
            .map((f) => f.date.toISOString().slice(0, 10)),
        }),
      ),
    };
  }

  async updateSettings(viewer: QueueViewer, input: UpdateSettings): Promise<AppointmentSettings> {
    await assertAppointmentsPackage(this.prisma, viewer.shopId);
    await this.prisma.appointmentSettings.upsert({
      where: { shopId: viewer.shopId },
      update: input,
      create: { shopId: viewer.shopId, ...input },
    });
    return this.get(viewer);
  }
}

function toQueueView(
  q: LoadedQueue,
  extra: Pick<AppointmentQueue, 'open' | 'staffIds' | 'frozenDates'>,
): AppointmentQueue {
  return {
    id: q.id,
    name: q.name,
    subtitle: q.subtitle,
    schedule: q.schedule,
    sortOrder: q.sortOrder,
    active: q.active,
    overLimit: q.disabledAt !== null,
    ...extra,
  };
}
