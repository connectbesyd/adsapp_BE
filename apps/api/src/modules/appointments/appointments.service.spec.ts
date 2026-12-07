import { EMPTY_APPOINTMENT_SCHEDULE, ErrorCode, indiaDateTime } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { NotifierService } from '../notifications/notifier.service';
import type { AppointmentAvailabilityCache } from './appointment-availability';
import { AppointmentsService } from './appointments.service';
import { AppointmentJobsService } from './jobs/appointment-jobs.service';
import { ShopAppointmentsService } from './shop-appointments.service';

const DATE = '2026-12-02'; // Wednesday
const NOW = indiaDateTime(DATE, '07:30');
const schedule = {
  ...EMPTY_APPOINTMENT_SCHEDULE,
  wed: [{ start: '09:00', end: '11:00', minutes: 6 }],
};
const sessionRow = {
  id: 'sess',
  shopId: 's1',
  date: new Date(`${DATE}T00:00:00Z`),
  startsAt: indiaDateTime(DATE, '09:00'),
  endsAt: indiaDateTime(DATE, '11:00'),
  minutes: 6,
  firstToken: 1,
  tokenCount: 20,
  closedAt: null,
  closedReason: null,
  createdAt: NOW,
};
const appt = (over: Record<string, unknown> = {}) => ({
  id: 'a1',
  shopId: 's1',
  sessionId: 'sess',
  userId: 'u1',
  tokenNumber: 13,
  isExtra: false,
  expectedAt: indiaDateTime(DATE, '10:12'),
  customerName: 'Ravi',
  customerPhone: '+919000000001',
  source: 'online',
  status: 'confirmed',
  cancelledBy: null,
  statusReason: null,
  createdById: 'u1',
  decidedById: null,
  decidedAt: null,
  dayAlertAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  session: { startsAt: sessionRow.startsAt, endsAt: sessionRow.endsAt },
  shop: { id: 's1', name: 'City Clinic', slug: 'city-clinic', whatsapp: null },
  ...over,
});
const failure = (p: Promise<unknown>) =>
  p.then(() => null).catch((e: AppError) => ({ code: e.code, details: e.details }));

describe('AppointmentsService.book (U-35)', () => {
  let shop: Record<string, unknown>;
  let settings: Record<string, unknown> | null;
  let dayCount: number;
  let upcomingCount: number;
  const tx = {
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'sess' }]),
    appointmentSession: {
      count: jest.fn().mockResolvedValue(1),
      createMany: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue(sessionRow),
    },
    appointment: {
      count: jest.fn((args: { where: { session?: unknown } }) =>
        Promise.resolve(args.where.session ? dayCount : upcomingCount),
      ),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn((args: { data: Record<string, unknown> }) =>
        Promise.resolve(appt({ ...args.data, id: 'new' })),
      ),
    },
  };
  const prisma = {
    shop: { findUnique: jest.fn(() => Promise.resolve(shop)) },
    appointmentSettings: { findUnique: jest.fn(() => Promise.resolve(settings)) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const notifier = { notify: jest.fn() };
  const cache = { forget: jest.fn() };
  const service = new AppointmentsService(
    prisma as unknown as PrismaService,
    { consume: jest.fn() } as unknown as RateLimitService,
    notifier as unknown as NotifierService,
    cache as unknown as AppointmentAvailabilityCache,
  );
  const input = {
    shopId: 's1',
    date: DATE,
    sessionStart: '09:00',
    name: 'Ravi',
    phone: '+919000000001',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    dayCount = 0;
    upcomingCount = 0;
    shop = {
      id: 's1',
      name: 'City Clinic',
      status: 'live',
      ownerId: 'owner',
      appointmentsUntil: new Date(NOW.getTime() + 30 * 86_400_000),
      staff: [{ userId: 'staff1', disabledAt: null }],
    };
    settings = {
      enabled: true,
      autoApprove: true,
      windowMode: 'days',
      daysAhead: 7,
      schedule,
    };
  });

  it('auto-approve: confirmed at once with the lowest token; shop and customer told', async () => {
    const view = await service.book('u1', input, NOW);
    expect(view).toMatchObject({ token: '#1', status: 'confirmed' });
    expect(view.window).toEqual({
      from: indiaDateTime(DATE, '09:00').toISOString(),
      to: indiaDateTime(DATE, '09:15').toISOString(),
    });
    expect(tx.$executeRaw).toHaveBeenCalled(); // per customer/shop lock
    expect(cache.forget).toHaveBeenCalledWith('s1'); // availability shows it at once
    const [[sent]] = notifier.notify.mock.calls as [[{ userId: string; type: string }[]]];
    expect(sent.map((n) => n.userId)).toEqual(['owner', 'staff1', 'u1']);
  });

  it('manual approval: the booking waits (pending) and holds its token', async () => {
    settings = { ...settings, autoApprove: false };
    const view = await service.book('u1', input, NOW);
    expect(view.status).toBe('pending');
  });

  it("owners and staff can't book at their own shop", async () => {
    await expect(failure(service.book('owner', input, NOW))).resolves.toMatchObject({
      code: ErrorCode.OWN_SHOP_APPOINTMENT,
    });
    await expect(failure(service.book('staff1', input, NOW))).resolves.toMatchObject({
      code: ErrorCode.OWN_SHOP_APPOINTMENT,
    });
  });

  it('no Appointments in the package, or bookings off: APPOINTMENTS_UNAVAILABLE', async () => {
    shop = { ...shop, appointmentsUntil: null };
    await expect(failure(service.book('u1', input, NOW))).resolves.toEqual({
      code: ErrorCode.APPOINTMENTS_UNAVAILABLE,
      details: { reason: 'package' },
    });
    shop = { ...shop, appointmentsUntil: new Date(NOW.getTime() + 86_400_000) };
    settings = { ...settings, enabled: false };
    await expect(failure(service.book('u1', input, NOW))).resolves.toEqual({
      code: ErrorCode.APPOINTMENTS_UNAVAILABLE,
      details: { reason: 'off' },
    });
  });

  it('only days inside the booking window', async () => {
    await expect(
      failure(service.book('u1', { ...input, date: '2026-12-20' }, NOW)),
    ).resolves.toEqual({
      code: ErrorCode.SESSION_UNAVAILABLE,
      details: { reason: 'outside_window' },
    });
  });

  it('at most 2 active tokens per shop per day', async () => {
    dayCount = 2;
    upcomingCount = 2;
    await expect(failure(service.book('u1', input, NOW))).resolves.toEqual({
      code: ErrorCode.APPOINTMENT_LIMIT,
      details: { limit: 2, scope: 'day' },
    });
    expect(tx.appointment.create).not.toHaveBeenCalled();
  });

  it('at most 3 upcoming tokens per shop across all days (N2 token squatting)', async () => {
    upcomingCount = 3; // e.g. one on each of three other days
    await expect(failure(service.book('u1', input, NOW))).resolves.toEqual({
      code: ErrorCode.APPOINTMENT_LIMIT,
      details: { limit: 3, scope: 'shop' },
    });
    expect(tx.appointment.create).not.toHaveBeenCalled();
    // Only upcoming tokens count: held statuses whose time is still ahead.
    expect(tx.appointment.count).toHaveBeenCalledWith({
      where: {
        userId: 'u1',
        shopId: 's1',
        status: { in: ['pending', 'confirmed'] },
        expectedAt: { gt: NOW },
      },
    });
  });

  it('a cancelled or used token frees a place under the all-days cap', async () => {
    upcomingCount = 2; // was 3; one cancelled, or its time has passed
    await expect(service.book('u1', input, NOW)).resolves.toMatchObject({ status: 'confirmed' });
    expect(tx.appointment.create).toHaveBeenCalled();
  });

  it('locks per customer and shop, not per day, so parallel bookings on other days queue', async () => {
    await service.book('u1', input, NOW);
    const [[parts, key]] = tx.$executeRaw.mock.calls as [[TemplateStringsArray, string]];
    expect(parts.join('?')).toContain('pg_advisory_xact_lock');
    expect(key).toBe('u1:s1');
  });
});

describe('ShopAppointmentsService.move (S-22)', () => {
  let current: Record<string, unknown> | null;
  let moved: number;
  const tx = {
    appointment: {
      findFirst: jest.fn(() => Promise.resolve(current)),
      updateMany: jest.fn(() => Promise.resolve({ count: moved })),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(appt({ status: 'rejected' }))),
    },
    activityLog: { create: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  const notifier = { notify: jest.fn() };
  const cache = { forget: jest.fn() };
  const service = new ShopAppointmentsService(
    prisma as unknown as PrismaService,
    notifier as unknown as NotifierService,
    cache as unknown as AppointmentAvailabilityCache,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    moved = 1;
    current = appt({ status: 'pending' });
  });

  it('rejecting tells the customer why', async () => {
    await service.move('s1', 'staff1', 'a1', { status: 'rejected', reason: 'Fully booked' }, NOW);
    expect(tx.appointment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'a1', shopId: 's1', status: 'pending' },
        data: expect.objectContaining({
          status: 'rejected',
          statusReason: 'Fully booked',
        }) as unknown,
      }),
    );
    const [[sent]] = notifier.notify.mock.calls as [[{ title: string; body: string }[]]];
    expect(sent[0]).toMatchObject({
      title: 'Token #13 not accepted',
      body: 'City Clinic: Fully booked',
    });
    expect(cache.forget).toHaveBeenCalledWith('s1'); // the freed number shows again
  });

  it('done and no-show only once the session has started', async () => {
    current = appt({ status: 'confirmed' });
    await expect(
      failure(service.move('s1', 'staff1', 'a1', { status: 'completed' }, NOW)),
    ).resolves.toMatchObject({ code: ErrorCode.APPOINTMENT_STATE_INVALID });
    await expect(
      service.move('s1', 'staff1', 'a1', { status: 'completed' }, indiaDateTime(DATE, '09:30')),
    ).resolves.toBeDefined();
  });

  it('refuses moves that go back, and a move another device made first', async () => {
    current = appt({ status: 'completed' });
    await expect(
      failure(service.move('s1', 'staff1', 'a1', { status: 'confirmed' }, NOW)),
    ).resolves.toMatchObject({ code: ErrorCode.APPOINTMENT_STATE_INVALID });
    current = appt({ status: 'pending' });
    moved = 0;
    await expect(
      failure(service.move('s1', 'staff1', 'a1', { status: 'confirmed' }, NOW)),
    ).resolves.toMatchObject({ code: ErrorCode.APPOINTMENT_STATE_INVALID });
  });
});

describe('AppointmentJobsService', () => {
  const rows = [appt({ id: 'a1' }), appt({ id: 'a2', userId: null })];
  const prisma = {
    appointment: {
      findMany: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
  };
  const notifier = { notify: jest.fn() };
  const jobs = new AppointmentJobsService(
    prisma as unknown as PrismaService,
    notifier as unknown as NotifierService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('cancels bookings nobody approved by their time and tells the customer', async () => {
    prisma.appointment.findMany
      .mockResolvedValueOnce(rows)
      .mockResolvedValueOnce([{ id: 'a1' }, { id: 'a2' }]);
    await expect(jobs.expirePending(NOW)).resolves.toBe(2);
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['a1', 'a2'] }, status: 'pending' },
        data: expect.objectContaining({ status: 'cancelled', cancelledBy: 'system' }) as unknown,
      }),
    );
    const [[sent]] = notifier.notify.mock.calls as [[unknown[]]];
    expect(sent).toHaveLength(1); // the walk-in has no account to tell
  });

  it('day alert: claims each booking once, then sends the window', async () => {
    prisma.appointment.findMany.mockResolvedValueOnce([rows[0]]).mockResolvedValueOnce([]);
    await expect(jobs.dayAlerts(NOW)).resolves.toBe(1);
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['a1'] }, dayAlertAt: null },
      data: { dayAlertAt: NOW },
    });
    const [[sent]] = notifier.notify.mock.calls as [[{ title: string; body: string }[]]];
    expect(sent[0]).toMatchObject({
      title: 'Today: token #13 at City Clinic',
      body: 'Please come between 9:45–10:30 AM.',
    });
  });
});
