import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import type { BillingAdminService } from '../billing/billing-admin.service';
import type { EventModerationService } from '../moderation/event-moderation.service';
import type { ModerationService } from '../moderation/moderation.service';
import type { NotifierService } from '../notifications/notifier.service';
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
});
