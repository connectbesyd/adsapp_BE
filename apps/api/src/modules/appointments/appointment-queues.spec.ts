import { EMPTY_APPOINTMENT_SCHEDULE, ErrorCode, indiaDateTime } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { AppointmentAvailabilityCache } from './appointment-availability';
import { applyQueuePlanLimit, handledQueueIds, queueRecipients } from './appointment-queues';
import { AppointmentQueuesService } from './appointment-queues.service';
import type { AppointmentSettingsService } from './appointment-settings.service';

const NOW = indiaDateTime('2026-12-02', '07:30');
const failure = (p: Promise<unknown>) =>
  p.then(() => null).catch((e: AppError) => ({ code: e.code, details: e.details }));

/** Package rows as shopPackage() reads them. */
const pkg = (maxAppointmentQueues: number) => ({
  package: {
    code: 'basic_appointments',
    name: 'Basic + Appointments',
    includesAppointments: true,
    includesDelivery: false,
    maxOffers: 10,
    maxCoupons: 3,
    maxBanners: 0,
    maxStaff: 1,
    maxShopVideos: 3,
    maxAppointmentQueues,
    priorityRanking: false,
    notifyFollowers: true,
    allInsights: true,
    whatsappCreditsMonthly: 0,
    plan: { code: 'basic' },
  },
});

describe('applyQueuePlanLimit (package limit on queues)', () => {
  const rows = (...disabled: boolean[]) =>
    disabled.map((d, i) => ({ id: `q${i + 1}`, disabledAt: d ? NOW : null }));

  function db(max: number, queues: ReturnType<typeof rows>) {
    return {
      shop: { findUnique: jest.fn().mockResolvedValue(pkg(max)) },
      appointmentQueue: {
        findMany: jest.fn().mockResolvedValue(queues),
        updateMany: jest.fn(),
      },
    };
  }

  it('a downgrade switches off the newest queues; deleted ones are not counted', async () => {
    const d = db(1, rows(false, false, false));
    await expect(applyQueuePlanLimit(d as unknown as PrismaService, 's1', NOW)).resolves.toEqual({
      enabled: 0,
      disabled: 2,
    });
    expect(d.appointmentQueue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { shopId: 's1', archivedAt: null },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    );
    expect(d.appointmentQueue.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['q2', 'q3'] } },
      data: { disabledAt: NOW },
    });
  });

  it('an upgrade switches them back on', async () => {
    const d = db(5, rows(false, true, true));
    await expect(applyQueuePlanLimit(d as unknown as PrismaService, 's1', NOW)).resolves.toEqual({
      enabled: 2,
      disabled: 0,
    });
    expect(d.appointmentQueue.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['q2', 'q3'] } },
      data: { disabledAt: null },
    });
  });

  it('a shop with no package (Free) has none on', async () => {
    const d = db(0, rows(false));
    d.shop.findUnique.mockResolvedValue({ package: null });
    await expect(applyQueuePlanLimit(d as unknown as PrismaService, 's1', NOW)).resolves.toEqual({
      enabled: 0,
      disabled: 1,
    });
  });
});

describe('who handles which queue', () => {
  it('the owner and staff on no queue handle all; a doctor only their own', async () => {
    const links = jest.fn();
    const db = { appointmentQueueStaff: { findMany: links } } as never;
    await expect(handledQueueIds(db, { shopId: 's1', role: 'owner', userId: 'o' })).resolves.toBe(
      null,
    );
    expect(links).not.toHaveBeenCalled();
    links.mockResolvedValueOnce([]);
    await expect(
      handledQueueIds(db, { shopId: 's1', role: 'staff', userId: 'reception' }),
    ).resolves.toBe(null);
    links.mockResolvedValueOnce([{ queueId: 'q2' }]);
    await expect(
      handledQueueIds(db, { shopId: 's1', role: 'staff', userId: 'anil' }),
    ).resolves.toEqual(['q2']);
    expect(links).toHaveBeenLastCalledWith({
      where: { staff: { userId: 'anil', shopId: 's1' } },
      select: { queueId: true },
    });
  });

  it('alerts go to the owner and the active staff who handle the queue', () => {
    const shop = {
      ownerId: 'owner',
      staff: [
        { userId: 'reception', disabledAt: null, queues: [] },
        { userId: 'meera', disabledAt: null, queues: [{ queueId: 'q1' }] },
        { userId: 'anil', disabledAt: null, queues: [{ queueId: 'q2' }] },
        { userId: 'paused', disabledAt: NOW, queues: [] },
      ],
    };
    expect(queueRecipients(shop, 'q1')).toEqual(['owner', 'reception', 'meera']);
  });
});

describe('AppointmentQueuesService (S-21)', () => {
  let count: number;
  let upcoming: number;
  let history: number;
  let locked: { id: string }[];
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(() => Promise.resolve(locked)),
    shop: { findUnique: jest.fn() },
    appointmentQueue: {
      count: jest.fn(() => Promise.resolve(count)),
      create: jest.fn().mockResolvedValue({ id: 'new' }),
      update: jest.fn(),
      delete: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    appointmentQueueStaff: { deleteMany: jest.fn(), createMany: jest.fn() },
    appointment: { count: jest.fn(() => Promise.resolve(upcoming)) },
    appointmentSession: { count: jest.fn(() => Promise.resolve(history)) },
    activityLog: { create: jest.fn() },
  };
  const prisma = {
    ...tx,
    shop: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        appointmentsUntil: new Date(Date.now() + 30 * 86_400_000),
      }),
    },
    appointmentQueue: {
      ...tx.appointmentQueue,
      findFirst: jest.fn().mockResolvedValue({
        id: 'q1',
        name: 'Dr. Meera',
        subtitle: null,
        schedule: EMPTY_APPOINTMENT_SCHEDULE,
        sortOrder: 0,
        active: true,
        disabledAt: null,
        archivedAt: null,
      }),
    },
    shopStaff: { count: jest.fn() },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const settings = { get: jest.fn().mockResolvedValue({ queues: [] }) };
  const cache = { forget: jest.fn() };
  const service = new AppointmentQueuesService(
    prisma as unknown as PrismaService,
    settings as unknown as AppointmentSettingsService,
    cache as unknown as AppointmentAvailabilityCache,
  );
  const owner = { shopId: 's1', role: 'owner' as const, userId: 'owner' };

  beforeEach(() => {
    jest.clearAllMocks();
    count = 0;
    upcoming = 0;
    history = 0;
    locked = [{ id: 'q1' }];
    tx.shop.findUnique.mockResolvedValue(pkg(3));
  });

  it('adds a queue within the package limit, under a per-shop lock', async () => {
    count = 2;
    await service.create(owner, { name: 'Dr. Anil', subtitle: 'General' });
    expect(tx.$executeRaw).toHaveBeenCalled(); // pg_advisory_xact_lock
    expect(tx.appointmentQueue.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        shopId: 's1',
        name: 'Dr. Anil',
        subtitle: 'General',
        schedule: EMPTY_APPOINTMENT_SCHEDULE,
        sortOrder: 2,
      }) as unknown,
    });
    expect(cache.forget).toHaveBeenCalledWith('s1');
  });

  it('past the limit: PLAN_LIMIT_REACHED for appointment_queue', async () => {
    count = 3;
    await expect(failure(service.create(owner, { name: 'Dr. Four' }))).resolves.toEqual({
      code: ErrorCode.PLAN_LIMIT_REACHED,
      details: {
        resource: 'appointment_queue',
        limit: 3,
        plan: 'basic',
        package: 'basic_appointments',
      },
    });
    expect(tx.appointmentQueue.create).not.toHaveBeenCalled();
  });

  it('staff for a queue must be logins of this shop', async () => {
    prisma.shopStaff.count.mockResolvedValueOnce(1);
    await expect(
      failure(
        service.update(owner, 'q1', {
          staffIds: ['0193b3a0-0000-7000-8000-000000000001', '0193b3a0-0000-7000-8000-000000000002'],
        }),
      ),
    ).resolves.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    prisma.shopStaff.count.mockResolvedValueOnce(1);
    await service.update(owner, 'q1', { staffIds: ['0193b3a0-0000-7000-8000-000000000001'] });
    expect(tx.appointmentQueueStaff.deleteMany).toHaveBeenCalledWith({ where: { queueId: 'q1' } });
    expect(tx.appointmentQueueStaff.createMany).toHaveBeenCalledWith({
      data: [{ queueId: 'q1', staffId: '0193b3a0-0000-7000-8000-000000000001' }],
    });
  });

  it("a queue with upcoming tokens can't be deleted", async () => {
    upcoming = 4;
    await expect(failure(service.remove(owner, 'q1', NOW))).resolves.toEqual({
      code: ErrorCode.QUEUE_HAS_BOOKINGS,
      details: { upcoming: 4 },
    });
    expect(tx.appointmentQueue.delete).not.toHaveBeenCalled();
    expect(tx.appointmentQueue.update).not.toHaveBeenCalled();
  });

  it('a queue with past tokens is archived (history keeps its name); one without is deleted', async () => {
    history = 12;
    await service.remove(owner, 'q1', NOW);
    expect(tx.appointmentQueue.update).toHaveBeenCalledWith({
      where: { id: 'q1' },
      data: { archivedAt: NOW, active: false },
    });
    expect(tx.appointmentQueueStaff.deleteMany).toHaveBeenCalledWith({ where: { queueId: 'q1' } });
    // The freed place lets a queue switched off by the limit come back.
    expect(tx.appointmentQueue.findMany).toHaveBeenCalled();

    jest.clearAllMocks();
    history = 0;
    await service.remove(owner, 'q1', NOW);
    expect(tx.appointmentQueue.delete).toHaveBeenCalledWith({ where: { id: 'q1' } });
  });

  it('another shop’s queue, or one already deleted, is NOT_FOUND', async () => {
    locked = [];
    await expect(failure(service.remove(owner, 'q1', NOW))).resolves.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});
