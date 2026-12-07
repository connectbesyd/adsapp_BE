import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AppointmentSchedule,
  type AppointmentSettings,
  appointmentsAccess,
  appointmentsPackageActive,
  EMPTY_APPOINTMENT_SCHEDULE,
  ErrorCode,
  indiaDate,
  type updateAppointmentScheduleSchema,
  type updateAppointmentSettingsSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { dbDate, readSchedule } from './appointment-days';

type UpdateSettings = z.output<typeof updateAppointmentSettingsSchema>;
type UpdateSchedule = z.output<typeof updateAppointmentScheduleSchema>;

export interface LoadedSettings {
  enabled: boolean;
  autoApprove: boolean;
  windowMode: 'days' | 'month_end';
  daysAhead: number;
  schedule: AppointmentSchedule;
}

export const DEFAULT_APPOINTMENT_SETTINGS: LoadedSettings = {
  enabled: false,
  autoApprove: true,
  windowMode: 'days',
  daysAhead: 7,
  schedule: EMPTY_APPOINTMENT_SCHEDULE,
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
    schedule: readSchedule(row.schedule),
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

/**
 * Booking settings (S-21). The owner switches bookings on and off, picks
 * auto-approve or approving each booking, and how far ahead customers can
 * book; owner and staff set the weekly sessions. Saving needs a package that
 * includes Appointments; when it ends the settings are kept but bookings stop.
 * A day that already has tokens (or a closed session) keeps the sessions it
 * had: schedule changes apply to the days without tokens.
 */
@Injectable()
export class AppointmentSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(shopId: string, now = new Date()): Promise<AppointmentSettings> {
    const [shop, settings, frozen] = await Promise.all([
      this.prisma.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { status: true, appointmentsUntil: true },
      }),
      loadAppointmentSettings(this.prisma, shopId),
      this.prisma.appointmentSession.findMany({
        where: { shopId, date: { gte: dbDate(indiaDate(now)) } },
        select: { date: true },
        distinct: ['date'],
        orderBy: { date: 'asc' },
      }),
    ]);
    const access = appointmentsAccess(shop, settings, now);
    const active = appointmentsPackageActive(shop, now);
    return {
      ...settings,
      open: access.open,
      reason: access.reason,
      packageActiveUntil: active ? shop.appointmentsUntil!.toISOString() : null,
      frozenDates: frozen.map((f) => f.date.toISOString().slice(0, 10)),
    };
  }

  async updateSettings(shopId: string, input: UpdateSettings): Promise<AppointmentSettings> {
    await this.assertPackage(shopId);
    await this.prisma.appointmentSettings.upsert({
      where: { shopId },
      update: input,
      create: { shopId, ...input, schedule: EMPTY_APPOINTMENT_SCHEDULE },
    });
    return this.get(shopId);
  }

  async updateSchedule(shopId: string, input: UpdateSchedule): Promise<AppointmentSettings> {
    await this.assertPackage(shopId);
    await this.prisma.appointmentSettings.upsert({
      where: { shopId },
      update: { schedule: input.schedule },
      create: { shopId, schedule: input.schedule },
    });
    return this.get(shopId);
  }

  private async assertPackage(shopId: string): Promise<void> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { appointmentsUntil: true },
    });
    if (!appointmentsPackageActive(shop)) throw packageRequired();
  }
}
