import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AppointmentSettings,
  type createAppointmentQueueSchema,
  EMPTY_APPOINTMENT_SCHEDULE,
  ErrorCode,
  UPCOMING_APPOINTMENT_STATUSES,
  type updateAppointmentQueueSchema,
  type updateAppointmentScheduleSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { shopPackage } from '../billing/shop-package';
import { AppointmentAvailabilityCache } from './appointment-availability';
import {
  applyQueuePlanLimit,
  handledQueue,
  queueNotFound,
  type QueueViewer,
} from './appointment-queues';
import { AppointmentSettingsService, assertAppointmentsPackage } from './appointment-settings.service';

type Create = z.output<typeof createAppointmentQueueSchema>;
type Update = z.output<typeof updateAppointmentQueueSchema>;
type Schedule = z.output<typeof updateAppointmentScheduleSchema>;

/**
 * Queues (S-21): a clinic's doctors, a salon's chairs, a car wash's bays. The
 * owner adds, renames, orders, switches off and deletes them and picks which
 * staff logins handle each; the owner and those staff set a queue's weekly
 * sessions. At most the package's `maxAppointmentQueues`. Every answer is the
 * whole settings view, so the screen refreshes from one response.
 */
@Injectable()
export class AppointmentQueuesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AppointmentSettingsService,
    private readonly availabilityCache: AppointmentAvailabilityCache,
  ) {}

  async create(viewer: QueueViewer, input: Create): Promise<AppointmentSettings> {
    const { shopId } = viewer;
    await assertAppointmentsPackage(this.prisma, shopId);
    await this.prisma.$transaction(async (tx) => {
      // One add at a time per shop, so two taps can't pass the limit together.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`queues:${shopId}`}, 0))`;
      const [count, pkg] = await Promise.all([
        tx.appointmentQueue.count({ where: { shopId, archivedAt: null } }),
        shopPackage(tx, shopId),
      ]);
      const limit = pkg.maxAppointmentQueues;
      if (count >= limit) {
        throw new AppError(
          ErrorCode.PLAN_LIMIT_REACHED,
          limit === 0
            ? "Your package doesn't include appointment queues."
            : `Your package allows ${limit} queue${limit === 1 ? '' : 's'} (doctors, chairs or counters). Upgrade or delete one first.`,
          HttpStatus.FORBIDDEN,
          { resource: 'appointment_queue', limit, plan: pkg.planCode, package: pkg.code },
        );
      }
      const queue = await tx.appointmentQueue.create({
        data: {
          shopId,
          name: input.name,
          subtitle: input.subtitle ?? null,
          schedule: input.schedule ?? EMPTY_APPOINTMENT_SCHEDULE,
          sortOrder: Math.min(count, 100),
        },
      });
      await logActivity(tx, {
        actorId: viewer.userId,
        action: 'appointment_queue.create',
        targetType: 'appointment_queue',
        targetId: queue.id,
        after: { name: input.name },
      });
    });
    await this.availabilityCache.forget(shopId);
    return this.settings.get(viewer);
  }

  async update(viewer: QueueViewer, id: string, input: Update): Promise<AppointmentSettings> {
    const { shopId } = viewer;
    await assertAppointmentsPackage(this.prisma, shopId);
    const queue = await handledQueue(this.prisma, viewer, id);
    if (input.staffIds) await this.assertShopStaff(shopId, input.staffIds);
    const { staffIds, ...fields } = input;
    await this.prisma.$transaction(async (tx) => {
      if (Object.keys(fields).length > 0) {
        await tx.appointmentQueue.update({ where: { id }, data: fields });
      }
      if (staffIds) {
        await tx.appointmentQueueStaff.deleteMany({ where: { queueId: id } });
        await tx.appointmentQueueStaff.createMany({
          data: [...new Set(staffIds)].map((staffId) => ({ queueId: id, staffId })),
        });
      }
      await logActivity(tx, {
        actorId: viewer.userId,
        action: 'appointment_queue.update',
        targetType: 'appointment_queue',
        targetId: id,
        before: { name: queue.name, subtitle: queue.subtitle, active: queue.active },
        after: input,
      });
    });
    await this.availabilityCache.forget(shopId);
    return this.settings.get(viewer);
  }

  /** Days that already have tokens or a closed session keep their sessions (`frozenDates`). */
  async updateSchedule(
    viewer: QueueViewer,
    id: string,
    input: Schedule,
  ): Promise<AppointmentSettings> {
    await assertAppointmentsPackage(this.prisma, viewer.shopId);
    await handledQueue(this.prisma, viewer, id);
    await this.prisma.appointmentQueue.update({
      where: { id },
      data: { schedule: input.schedule },
    });
    await this.availabilityCache.forget(viewer.shopId);
    return this.settings.get(viewer);
  }

  /**
   * Deletes a queue that has no upcoming tokens (else QUEUE_HAS_BOOKINGS:
   * close its days first, which tells the customers). A queue with past
   * tokens is archived, so "My appointments" still shows its name; one
   * without any is deleted. Either way it frees a place in the package's
   * limit, so a queue switched off by the limit may come back on.
   */
  async remove(viewer: QueueViewer, id: string, now = new Date()): Promise<AppointmentSettings> {
    const { shopId } = viewer;
    await this.prisma.$transaction(async (tx) => {
      // Locks out bookings into this queue until the delete is done (issueToken takes FOR SHARE).
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM appointment_queues
        WHERE id = ${id}::uuid AND shop_id = ${shopId}::uuid AND archived_at IS NULL
        FOR UPDATE`;
      if (locked.length === 0) throw queueNotFound();
      const upcoming = await tx.appointment.count({
        where: {
          session: { queueId: id },
          status: { in: [...UPCOMING_APPOINTMENT_STATUSES] },
          expectedAt: { gt: now },
        },
      });
      if (upcoming > 0) {
        throw new AppError(
          ErrorCode.QUEUE_HAS_BOOKINGS,
          `This queue has ${upcoming} upcoming token${upcoming === 1 ? '' : 's'}. Close its days first; the customers will be told.`,
          HttpStatus.CONFLICT,
          { upcoming },
        );
      }
      const history = await tx.appointmentSession.count({ where: { queueId: id } });
      if (history > 0) {
        await tx.appointmentQueue.update({
          where: { id },
          data: { archivedAt: now, active: false },
        });
        await tx.appointmentQueueStaff.deleteMany({ where: { queueId: id } });
      } else {
        await tx.appointmentQueue.delete({ where: { id } });
      }
      await applyQueuePlanLimit(tx, shopId, now);
      await logActivity(tx, {
        actorId: viewer.userId,
        action: 'appointment_queue.delete',
        targetType: 'appointment_queue',
        targetId: id,
        after: { archived: history > 0 },
      });
    });
    await this.availabilityCache.forget(shopId);
    return this.settings.get(viewer);
  }

  private async assertShopStaff(shopId: string, staffIds: readonly string[]): Promise<void> {
    const unique = [...new Set(staffIds)];
    const found = await this.prisma.shopStaff.count({ where: { id: { in: unique }, shopId } });
    if (found !== unique.length) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        'Pick staff logins of your own shop.',
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'staffIds', message: 'Unknown staff login' }] },
      );
    }
  }
}
