import { HttpStatus } from '@nestjs/common';
import {
  APPOINTMENT_QUEUE_HARD_MAX,
  type AppointmentSchedule,
  ErrorCode,
  QUEUE_PACK_SIZE,
  queueBookable,
  type ShopRole,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { shopPackage } from '../billing/shop-package';
import { readSchedule } from './appointment-days';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService;

/**
 * Queues: a shop's doctors, chairs or bays, each with its own weekly sessions
 * and token numbers (rule 17). Helpers shared by the appointments module and
 * billing (the package's queue limit).
 */

/** Who is looking at the shop dashboard. */
export interface QueueViewer {
  shopId: string;
  role: ShopRole;
  userId: string;
}

export interface LoadedQueue {
  id: string;
  name: string;
  subtitle: string | null;
  schedule: AppointmentSchedule;
  sortOrder: number;
  active: boolean;
  disabledAt: Date | null;
  archivedAt: Date | null;
}

const queueSelect = {
  id: true,
  name: true,
  subtitle: true,
  schedule: true,
  sortOrder: true,
  active: true,
  disabledAt: true,
  archivedAt: true,
} satisfies Prisma.AppointmentQueueSelect;

/** Display order: the owner's order, then oldest first. */
export const queueOrder: Prisma.AppointmentQueueOrderByWithRelationInput[] = [
  { sortOrder: 'asc' },
  { createdAt: 'asc' },
  { id: 'asc' },
];

/** The shop's queues that aren't deleted, in display order, schedules parsed. */
export async function loadQueues(
  db: Pick<Tx, 'appointmentQueue'>,
  shopId: string,
): Promise<LoadedQueue[]> {
  const rows = await db.appointmentQueue.findMany({
    where: { shopId, archivedAt: null },
    orderBy: queueOrder,
    select: queueSelect,
  });
  return rows.map((q) => ({ ...q, schedule: readSchedule(q.schedule) }));
}

/** Only the queues customers can book (on, within the limit). */
export function bookableQueues(queues: readonly LoadedQueue[]): LoadedQueue[] {
  return queues.filter(queueBookable);
}

/**
 * The queues a login handles: null = all of them (the owner, or staff on no
 * queue such as a receptionist); otherwise the ids of the queues the staff
 * login is on (a doctor's own login).
 */
export async function handledQueueIds(
  db: Pick<Tx, 'appointmentQueueStaff'>,
  viewer: QueueViewer,
): Promise<string[] | null> {
  if (viewer.role === 'owner') return null;
  const links = await db.appointmentQueueStaff.findMany({
    where: { staff: { userId: viewer.userId, shopId: viewer.shopId } },
    select: { queueId: true },
  });
  return links.length > 0 ? links.map((l) => l.queueId) : null;
}

export function handles(handled: readonly string[] | null, queueId: string): boolean {
  return handled === null || handled.includes(queueId);
}

export const queueNotFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Queue not found.', HttpStatus.NOT_FOUND);

/** The shop's queue (not deleted) that this login handles, or NOT_FOUND. */
export async function handledQueue(
  db: Pick<Tx, 'appointmentQueue' | 'appointmentQueueStaff'>,
  viewer: QueueViewer,
  queueId: string,
): Promise<LoadedQueue> {
  const [row, handled] = await Promise.all([
    db.appointmentQueue.findFirst({
      where: { id: queueId, shopId: viewer.shopId, archivedAt: null },
      select: queueSelect,
    }),
    handledQueueIds(db, viewer),
  ]);
  if (!row || !handles(handled, row.id)) throw queueNotFound();
  return { ...row, schedule: readSchedule(row.schedule) };
}

/**
 * Keeps the shop's queues within its package's `maxAppointmentQueues`: the
 * oldest stay on, newer ones get `disabledAt` (no new bookings; tokens already
 * given stay valid) and are switched back on after an upgrade. Deleted
 * (archived) queues don't count. Called with `applyStaffPlanLimit` whenever
 * billing changes the shop's package, and after a queue is deleted.
 */
export async function applyQueuePlanLimit(
  db: Db,
  shopId: string,
  now = new Date(),
): Promise<{ enabled: number; disabled: number }> {
  const max = (await shopPackage(db, shopId)).maxAppointmentQueues;
  const rows = await db.appointmentQueue.findMany({
    where: { shopId, archivedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, disabledAt: true },
  });
  const toEnable = rows
    .slice(0, max)
    .filter((r) => r.disabledAt !== null)
    .map((r) => r.id);
  const toDisable = rows
    .slice(max)
    .filter((r) => r.disabledAt === null)
    .map((r) => r.id);
  if (toEnable.length > 0) {
    await db.appointmentQueue.updateMany({
      where: { id: { in: toEnable } },
      data: { disabledAt: null },
    });
  }
  if (toDisable.length > 0) {
    await db.appointmentQueue.updateMany({
      where: { id: { in: toDisable } },
      data: { disabledAt: now },
    });
  }
  return { enabled: toEnable.length, disabled: toDisable.length };
}

/**
 * `applyQueuePlanLimit` for every shop on one package in one statement, when
 * the super admin changes the package's `maxAppointmentQueues`. Run it in the
 * transaction that updated the package, so it sees the new limit.
 */
export async function applyPackageQueueLimit(
  db: Db,
  packageId: string,
  now = new Date(),
): Promise<{ enabled: number; disabled: number }> {
  const changed = await db.$queryRaw<{ enabled: boolean }[]>`
    WITH ranked AS (
      SELECT q.id,
             row_number() OVER (PARTITION BY q.shop_id ORDER BY q.created_at, q.id)
               <= LEAST(
                    p.max_appointment_queues
                      + CASE WHEN p.includes_appointments THEN s.queue_packs * ${QUEUE_PACK_SIZE} ELSE 0 END,
                    ${APPOINTMENT_QUEUE_HARD_MAX}
                  ) AS keep
      FROM appointment_queues q
      JOIN shops s ON s.id = q.shop_id
      JOIN packages p ON p.id = s.package_id
      WHERE s.package_id = ${packageId}::uuid AND q.archived_at IS NULL
    )
    UPDATE appointment_queues t
    SET disabled_at = CASE WHEN r.keep THEN NULL ELSE ${now} END
    FROM ranked r
    WHERE t.id = r.id AND (t.disabled_at IS NULL) <> r.keep
    RETURNING r.keep AS enabled`;
  const enabled = changed.filter((r) => r.enabled).length;
  return { enabled, disabled: changed.length - enabled };
}

/** A staff login with the queues it is on (none = all). */
export interface StaffQueues {
  userId: string;
  disabledAt: Date | null;
  queues: { queueId: string }[];
}

export const staffQueuesSelect = {
  userId: true,
  disabledAt: true,
  queues: { select: { queueId: true } },
} satisfies Prisma.ShopStaffSelect;

/** Who hears about a booking in a queue: the owner and the active staff who handle it. */
export function queueRecipients(
  shop: { ownerId: string; staff: readonly StaffQueues[] },
  queueId: string,
): string[] {
  const staff = shop.staff.filter(
    (s) => !s.disabledAt && (s.queues.length === 0 || s.queues.some((q) => q.queueId === queueId)),
  );
  return [shop.ownerId, ...staff.map((s) => s.userId)];
}
