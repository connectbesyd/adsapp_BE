import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import type { BillingAdminService } from '../billing/billing-admin.service';
import type { EventModerationService } from '../moderation/event-moderation.service';
import type { ModerationService } from '../moderation/moderation.service';
import type { NotifierService } from '../notifications/notifier.service';
import { argOf } from '../../testing/mock-args';
import { ApprovalsService } from './approvals.service';

const superAdmin: RequestUser = { id: 'sa', role: 'super_admin', sessionId: 'x' };

describe('ApprovalsService (A-15)', () => {
  let claimed: number;
  const row = {
    id: 'ap1',
    type: 'refund',
    status: 'approved',
    targetType: 'payment',
    targetId: 'p1',
    payload: { amount: 10000 },
    reason: 'Double charge',
    requestedById: 'm1',
    requestedBy: { id: 'm1', name: 'Manager', role: 'manager' },
    decidedBy: null,
    decisionNote: null,
    decidedAt: null,
    createdAt: new Date(),
  };
  const prisma = {
    approvalRequest: {
      updateMany: jest.fn(() => Promise.resolve({ count: claimed })),
      findUnique: jest.fn().mockResolvedValue(row),
      findUniqueOrThrow: jest.fn().mockResolvedValue(row),
      update: jest.fn(),
    },
    activityLog: { create: jest.fn() },
    subscription: { findUnique: jest.fn(), findFirst: jest.fn() },
  };
  const billing = { doRefund: jest.fn(), doExtend: jest.fn(), doCancel: jest.fn() };
  const notifier = { notify: jest.fn() };
  const service = new ApprovalsService(
    prisma as unknown as PrismaService,
    billing as unknown as BillingAdminService,
    {} as ModerationService,
    notifier as unknown as NotifierService,
    {} as EventModerationService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    claimed = 1;
  });

  it('approving runs the requested refund as the super admin and tells the requester', async () => {
    await service.approve(superAdmin, 'ap1', 'ok', null);
    expect(prisma.approvalRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'ap1', status: 'pending' } }),
    );
    expect(billing.doRefund).toHaveBeenCalledWith('sa', 'p1', 10000, 'Double charge', null);
    expect(notifier.notify).toHaveBeenCalledWith([expect.objectContaining({ userId: 'm1' })]);
  });

  it('a request is decided once', async () => {
    claimed = 0;
    await expect(
      service.approve(superAdmin, 'ap1', null, null).catch((e: AppError) => e.code),
    ).resolves.toBe(ErrorCode.APPROVAL_DECIDED);
    expect(billing.doRefund).not.toHaveBeenCalled();
  });

  it('if the action fails, the request goes back to the queue', async () => {
    billing.doRefund.mockRejectedValueOnce(new Error('razorpay down'));
    await expect(service.approve(superAdmin, 'ap1', null, null)).rejects.toThrow('razorpay down');
    expect(prisma.approvalRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'pending' }) as unknown }),
    );
  });
  describe('extend and cancel check the subscription again (audit B5)', () => {
    const requestedAt = new Date('2026-12-01T10:00:00Z');
    const extendRow = {
      ...row,
      type: 'extend_subscription',
      targetType: 'subscription',
      targetId: 's1',
      payload: { days: 30, seen: { status: 'active', cancelAtPeriodEnd: false } },
      reason: 'Goodwill',
      createdAt: requestedAt,
    };
    const sub = (over: Record<string, unknown> = {}) => ({
      id: 's1',
      shopId: 'shop1',
      kind: 'plan',
      status: 'active',
      cancelAtPeriodEnd: false,
      ...over,
    });
    const approveExtend = () => {
      prisma.approvalRequest.findUnique.mockResolvedValueOnce(extendRow);
      return service.approve(superAdmin, 'ap1', null, null).catch((e: AppError) => e);
    };
    const expectClosed = (result: unknown) => {
      expect(result).toHaveProperty('code', ErrorCode.SUBSCRIPTION_CHANGED);
      expect(billing.doExtend).not.toHaveBeenCalled();
      const closed = argOf<{ where: unknown; data: { status: string; decisionNote: string } }>(
        prisma.approvalRequest.update,
      );
      expect(closed.where).toEqual({ id: 'ap1' });
      expect(closed.data.status).toBe('rejected');
      expect(closed.data.decisionNote).toMatch(/^Subscription changed: /);
      expect(notifier.notify).toHaveBeenCalledWith([
        expect.objectContaining({ userId: 'm1', title: 'Request rejected' }),
      ]);
    };

    it('runs the extension when the subscription is still the current one', async () => {
      prisma.subscription.findUnique.mockResolvedValue(sub());
      prisma.subscription.findFirst.mockResolvedValue(null);
      await approveExtend();
      expect(billing.doExtend).toHaveBeenCalledWith('sa', 's1', 30, 'Goodwill', null);
      const { where } = argOf<{ where: Record<string, unknown> }>(prisma.subscription.findFirst);
      expect(where).toMatchObject({
        shopId: 'shop1',
        kind: 'plan',
        id: { not: 's1' },
        createdAt: { gt: requestedAt },
      });
    });

    it('closes the request when the subscription ended since (e.g. a downgrade)', async () => {
      prisma.subscription.findUnique.mockResolvedValue(sub({ status: 'cancelled' }));
      expectClosed(await approveExtend());
    });

    it('closes the request when the shop has a newer subscription', async () => {
      prisma.subscription.findUnique.mockResolvedValue(sub());
      prisma.subscription.findFirst.mockResolvedValue({ id: 's2' });
      expectClosed(await approveExtend());
    });

    it('closes an extension when the subscription was set to end after the request', async () => {
      prisma.subscription.findUnique.mockResolvedValue(sub({ cancelAtPeriodEnd: true }));
      prisma.subscription.findFirst.mockResolvedValue(null);
      expectClosed(await approveExtend());
    });

    it('still cancels a checkout that is not paid yet', async () => {
      prisma.subscription.findUnique.mockResolvedValue(sub({ status: 'pending' }));
      prisma.subscription.findFirst.mockResolvedValue(null);
      prisma.approvalRequest.findUnique.mockResolvedValueOnce({
        ...extendRow,
        type: 'cancel_subscription',
        payload: { atPeriodEnd: false },
      });
      await service.approve(superAdmin, 'ap1', null, null);
      expect(billing.doCancel).toHaveBeenCalledWith('sa', 's1', false, 'Goodwill', null);
    });
  });

  it('lists approvals a page at a time with a cursor', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { ...row, id: 'a1' },
      { ...row, id: 'a2' },
      { ...row, id: 'a3' },
    ]);
    Object.assign(prisma.approvalRequest, { findMany });

    const page = await service.list(superAdmin, { status: 'pending', limit: 2, cursor: 'a0' });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: { id: 'a0' }, skip: 1, take: 3 }),
    );
    expect(page.approvals.map((a) => a.id)).toEqual(['a1', 'a2']);
    expect(page.nextCursor).toBe('a2');
  });
});

