import { EMPTY_APPOINTMENT_SCHEDULE, ErrorCode, indiaDateTime } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { issueToken } from './appointment-days';

const DATE = '2026-12-02'; // Wednesday
const schedule = {
  ...EMPTY_APPOINTMENT_SCHEDULE,
  wed: [{ start: '09:00', end: '09:30', minutes: 6 }], // #1–#5
};
const session = {
  id: 'sess',
  shopId: 's1',
  queueId: 'q1',
  date: new Date(`${DATE}T00:00:00Z`),
  startsAt: indiaDateTime(DATE, '09:00'),
  endsAt: indiaDateTime(DATE, '09:30'),
  minutes: 6,
  firstToken: 1,
  tokenCount: 5,
  closedAt: null as Date | null,
  closedReason: null as string | null,
  createdAt: new Date(),
};

describe('issueToken (no double tokens)', () => {
  let held: { tokenNumber: number; isExtra: boolean }[];
  let row: typeof session;
  let queueRow: { active: boolean; disabled_at: Date | null }[];
  let sessionLock: { id: string }[];
  const tx = {
    appointmentSession: {
      // The day is already saved unless a test says otherwise.
      findMany: jest.fn().mockResolvedValue([{ date: new Date(`${DATE}T00:00:00Z`) }]),
      createMany: jest.fn(),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(row)),
    },
    appointment: { findMany: jest.fn(() => Promise.resolve(held)) },
    // The queue row (FOR SHARE), then the session row (FOR UPDATE).
    $queryRaw: jest.fn((sql: TemplateStringsArray) =>
      Promise.resolve(sql.join('?').includes('appointment_queues') ? queueRow : sessionLock),
    ),
  };
  const early = indiaDateTime(DATE, '08:00');
  const issue = (over: Partial<Parameters<typeof issueToken>[1]> = {}) =>
    issueToken(tx as unknown as Prisma.TransactionClient, {
      queue: { id: 'q1', shopId: 's1', schedule },
      date: DATE,
      sessionStart: '09:00',
      now: early,
      allowExtra: false,
      shopSide: false,
      ...over,
    });
  const failure = (p: Promise<unknown>) =>
    p.then(() => null).catch((e: AppError) => ({ code: e.code, details: e.details }));

  beforeEach(() => {
    jest.clearAllMocks();
    held = [];
    row = { ...session };
    queueRow = [{ active: true, disabled_at: null }];
    sessionLock = [{ id: 'sess' }];
  });

  it('locks the session row and gives the lowest free number', async () => {
    held = [
      { tokenNumber: 1, isExtra: false },
      { tokenNumber: 3, isExtra: false },
    ];
    const t = await issue();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2); // queue FOR SHARE, session FOR UPDATE
    expect(t).toMatchObject({ tokenNumber: 2, isExtra: false });
    expect(t.expectedAt).toEqual(indiaDateTime(DATE, '09:06'));
  });

  it('a cancelled number is free again (only holding bookings are counted)', async () => {
    await issue();
    expect(tx.appointment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          sessionId: 'sess',
          status: { in: ['pending', 'confirmed', 'completed', 'no_show'] },
        },
      }),
    );
  });

  it('skips numbers whose time has passed', async () => {
    const t = await issue({ now: indiaDateTime(DATE, '09:10') });
    expect(t.tokenNumber).toBe(3); // #3 is at 9:12
  });

  it('saves the day from the schedule the first time', async () => {
    tx.appointmentSession.findMany.mockResolvedValueOnce([]);
    await issue();
    expect(tx.appointmentSession.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ shopId: 's1', queueId: 'q1', firstToken: 1, tokenCount: 5 })],
      skipDuplicates: true,
    });
  });

  it('a queue switched off takes walk-ins only; over the package limit or deleted, nothing', async () => {
    queueRow = [{ active: false, disabled_at: null }];
    await expect(failure(issue())).resolves.toEqual({
      code: ErrorCode.SESSION_UNAVAILABLE,
      details: { reason: 'queue_unavailable' },
    });
    await expect(issue({ shopSide: true })).resolves.toMatchObject({ tokenNumber: 1 });
    queueRow = [{ active: true, disabled_at: early }];
    await expect(failure(issue({ shopSide: true }))).resolves.toEqual({
      code: ErrorCode.SESSION_UNAVAILABLE,
      details: { reason: 'queue_unavailable' },
    });
    queueRow = [];
    await expect(failure(issue({ shopSide: true }))).resolves.toEqual({
      code: ErrorCode.SESSION_UNAVAILABLE,
      details: { reason: 'queue_unavailable' },
    });
  });

  it('full: SESSION_FULL, and the shop side may add an extra', async () => {
    held = [1, 2, 3, 4, 5].map((n) => ({ tokenNumber: n, isExtra: false }));
    await expect(failure(issue())).resolves.toEqual({
      code: ErrorCode.SESSION_FULL,
      details: { canAddExtra: false },
    });
    await expect(failure(issue({ shopSide: true }))).resolves.toEqual({
      code: ErrorCode.SESSION_FULL,
      details: { canAddExtra: true },
    });
  });

  it('extras are E1, E2 … (lowest free), after the session ends', async () => {
    held = [
      ...[1, 2, 3, 4, 5].map((n) => ({ tokenNumber: n, isExtra: false })),
      { tokenNumber: 1, isExtra: true },
    ];
    const t = await issue({ shopSide: true, allowExtra: true });
    expect(t).toMatchObject({ tokenNumber: 2, isExtra: true });
    expect(t.expectedAt).toEqual(indiaDateTime(DATE, '09:36'));
  });

  it('over: free numbers left but all in the past', async () => {
    held = [{ tokenNumber: 5, isExtra: false }];
    await expect(failure(issue({ now: indiaDateTime(DATE, '09:29') }))).resolves.toEqual({
      code: ErrorCode.SESSION_UNAVAILABLE,
      details: { reason: 'over' },
    });
  });

  it('closed sessions and unknown times are refused', async () => {
    row = { ...session, closedAt: early, closedReason: 'Doctor on leave' };
    await expect(failure(issue())).resolves.toEqual({
      code: ErrorCode.SESSION_UNAVAILABLE,
      details: { reason: 'closed' },
    });
    sessionLock = [];
    await expect(failure(issue({ sessionStart: '12:00' }))).resolves.toEqual({
      code: ErrorCode.SESSION_UNAVAILABLE,
      details: { reason: 'no_session' },
    });
  });
});
