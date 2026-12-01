import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import type { ApprovalRequestsService } from '../approvals/approval-requests.service';
import type { RequestUser } from '../auth/decorators';
import type { NotifierService } from '../notifications/notifier.service';
import { EventModerationService } from './event-moderation.service';
import type { ModerationService } from './moderation.service';

const DAY = 86_400_000;
const manager = { id: 'mgr', role: 'manager', sessionId: 's' } as RequestUser;
const support = { id: 'sup', role: 'support', sessionId: 's' } as RequestUser;

describe('EventModerationService (A-11b, rule 8)', () => {
  let status: string;
  const db = {
    localEvent: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: 'e1',
          title: 'Onam fair',
          status,
          userId: 'poster1',
          endsAt: new Date(Date.now() + DAY),
        }),
      ),
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({ status, endsAt: new Date(Date.now() + DAY) }),
      ),
      updateMany: jest.fn(),
    },
    report: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'r1', reporterId: 'u1' },
        { id: 'r2', reporterId: 'u2' },
      ]),
      updateMany: jest.fn(),
    },
    user: { update: jest.fn() },
    activityLog: { create: jest.fn() },
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const notifier = { notify: jest.fn() };
  const approvals = {
    request: jest.fn().mockResolvedValue({ status: 'requested', approvalId: 'ap1' }),
  };
  const moderation = { checkFalseReporters: jest.fn() };
  const service = new EventModerationService(
    prisma as unknown as PrismaService,
    { publicUrl: (k: string) => k } as unknown as StorageService,
    notifier as unknown as NotifierService,
    approvals as unknown as ApprovalRequestsService,
    moderation as unknown as ModerationService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  /** The status the last report update gave the reports. */
  const settled = () =>
    (db.report.updateMany.mock.calls.at(-1) as unknown as [{ data: { status: string } }])[0].data
      .status;
  const resolve = (actor: RequestUser, action: string, blockPoster = false) =>
    service.resolve(
      actor,
      'e1',
      { action: action as 'pause', note: 'Misleading poster', blockPoster },
      null,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    status = 'live';
    db.localEvent.updateMany.mockImplementation((args: { data: { status: string } }) => {
      status = args.data.status;
      return Promise.resolve({ count: 1 });
    });
  });

  it('a manager pauses a live event, settles its reports and tells the poster', async () => {
    await expect(resolve(manager, 'pause')).resolves.toMatchObject({
      status: 'done',
      reportsResolved: 2,
      eventState: 'paused',
    });
    expect(db.localEvent.updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', status: 'live' },
      data: { status: 'paused', statusReason: 'Misleading poster' },
    });
    expect(settled()).toBe('actioned');
    const [poster] = notifier.notify.mock.calls[0] as unknown as [{ userId: string }[]];
    expect(poster[0]!.userId).toBe('poster1');
    expect(db.activityLog.create).toHaveBeenCalled();
    expect(moderation.checkFalseReporters).not.toHaveBeenCalled();
  });

  it('dismiss changes nothing about the event and counts towards false reports', async () => {
    await resolve(manager, 'dismiss');
    expect(db.localEvent.updateMany).not.toHaveBeenCalled();
    expect(settled()).toBe('dismissed');
    expect(moderation.checkFalseReporters).toHaveBeenCalledWith(['u1', 'u2'], 'mgr');
  });

  it('only a paused event can be restored; a removed one stays removed', async () => {
    await expect(errorCode(resolve(manager, 'restore'))).resolves.toBe(
      ErrorCode.EVENT_STATE_INVALID,
    );
    status = 'removed';
    await expect(errorCode(resolve(manager, 'pause'))).resolves.toBe(ErrorCode.EVENT_STATE_INVALID);
    status = 'paused';
    await expect(resolve(manager, 'restore')).resolves.toMatchObject({ eventState: 'live' });
  });

  it('blocking the poster stops new events, only with pause or remove', async () => {
    await resolve(manager, 'remove', true);
    expect(db.user.update).toHaveBeenCalledWith({
      where: { id: 'poster1' },
      data: { canPostEvents: false },
    });
    db.user.update.mockClear();
    await resolve(manager, 'dismiss', true);
    expect(db.user.update).not.toHaveBeenCalled();
  });

  it('support can only ask: the request goes to the super admin, nothing changes', async () => {
    await expect(resolve(support, 'remove')).resolves.toMatchObject({
      status: 'requested',
      approvalId: 'ap1',
      reportsResolved: 0,
    });
    expect(approvals.request).toHaveBeenCalledWith(
      support,
      expect.objectContaining({ type: 'remove_content', targetType: 'event', targetId: 'e1' }),
      null,
    );
    expect(db.localEvent.updateMany).not.toHaveBeenCalled();
    await expect(errorCode(resolve(support, 'dismiss'))).resolves.toBe(ErrorCode.FORBIDDEN);
  });
});
