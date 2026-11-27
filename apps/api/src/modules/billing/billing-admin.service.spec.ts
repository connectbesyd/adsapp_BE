import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { ApprovalRequestsService } from '../approvals/approval-requests.service';
import type { RequestUser } from '../auth/decorators';
import { BillingAdminService } from './billing-admin.service';
import type { BillingSyncService } from './billing-sync.service';
import type { RazorpayClient } from './razorpay.client';

const superAdmin: RequestUser = { id: 'sa', role: 'super_admin', sessionId: 'x' };
const manager: RequestUser = { id: 'm1', role: 'manager', sessionId: 'x' };

describe('BillingAdminService (A-06, A-07, A-09, A-15)', () => {
  let payment: Record<string, unknown> | null;
  /** What Razorpay says is refunded on the payment so far. */
  let remoteRefunded: number;
  const db = {
    payment: {
      findUnique: jest.fn(() => Promise.resolve(payment)),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(payment)),
      update: jest.fn(),
    },
    plan: { findUnique: jest.fn(), update: jest.fn() },
    activityLog: { create: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const razorpay = {
    enabled: true,
    fetchPayment: jest.fn(() => Promise.resolve({ id: 'pay_1', amount_refunded: remoteRefunded })),
    refund: jest.fn().mockResolvedValue({ id: 'rfnd_1', amount: 10000 }),
  };
  const approvals = {
    request: jest.fn().mockResolvedValue({ status: 'requested', approvalId: 'ap1' }),
  };
  const service = new BillingAdminService(
    prisma as unknown as PrismaService,
    {} as SettingsService,
    razorpay as unknown as RazorpayClient,
    { sync: jest.fn() } as unknown as BillingSyncService,
    approvals as unknown as ApprovalRequestsService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    payment = { status: 'paid', amount: 59000, refundedAmount: 49000, razorpayPaymentId: 'pay_1' };
    remoteRefunded = 49000;
  });

  it("never refunds twice: a refund Razorpay made but we didn't save is saved, not sent again", async () => {
    // The first try refunded ₹100 at Razorpay, then saving it here failed
    // (the approval went back to the queue and was approved again).
    remoteRefunded = 59000;
    await service.doRefund(superAdmin.id, 'p1', 10000, 'Double charge');
    expect(razorpay.refund).not.toHaveBeenCalled();
    expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    expect(db.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ refundedAmount: 59000, status: 'refunded' }) as unknown,
      }),
    );
    expect(db.activityLog.create).toHaveBeenCalledTimes(1);
  });

  it("saves Razorpay's total once, even when the refund webhook saved it first", async () => {
    payment = { status: 'paid', amount: 59000, refundedAmount: 0, razorpayPaymentId: 'pay_1' };
    remoteRefunded = 0;
    // While the refund call ran, the refund webhook already saved ₹100 (10000 paise).
    db.payment.findUniqueOrThrow
      .mockResolvedValueOnce(payment)
      .mockResolvedValueOnce({ ...payment, refundedAmount: 10000 });
    await service.doRefund(superAdmin.id, 'p1', 10000, 'Late delivery');
    expect(razorpay.refund).toHaveBeenCalledWith('pay_1', 10000, { reason: 'Late delivery' });
    expect(db.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          refundedAmount: 10000,
          status: 'partially_refunded',
        }) as unknown,
      }),
    );
  });

  it('a manager asks for a refund: an approval request, no money moves', async () => {
    await expect(service.refund(manager, 'p1', { reason: 'Double charge' }, null)).resolves.toEqual(
      {
        status: 'requested',
        approvalId: 'ap1',
      },
    );
    expect(approvals.request).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ type: 'refund', targetId: 'p1', payload: { amount: 10000 } }),
      null,
    );
    expect(razorpay.refund).not.toHaveBeenCalled();
  });

  it('the super admin refunds at once, only what is left, and it is logged', async () => {
    await expect(
      service.refund(superAdmin, 'p1', { reason: 'Double charge' }, null),
    ).resolves.toEqual({
      status: 'done',
      approvalId: null,
    });
    expect(razorpay.refund).toHaveBeenCalledWith('pay_1', 10000, { reason: 'Double charge' });
    expect(db.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ refundedAmount: 59000, status: 'refunded' }) as unknown,
      }),
    );
    expect(db.activityLog.create).toHaveBeenCalled();
  });

  it('refuses more than what is left, or an unpaid payment', async () => {
    await expect(
      errorCode(service.refund(superAdmin, 'p1', { amount: 20000, reason: 'x x x' }, null)),
    ).resolves.toBe(ErrorCode.REFUND_INVALID);
    payment = { ...payment, status: 'failed' };
    await expect(errorCode(service.refund(manager, 'p1', { reason: 'x x x' }, null))).resolves.toBe(
      ErrorCode.REFUND_INVALID,
    );
    expect(approvals.request).not.toHaveBeenCalled();
  });

  it('Free stays at ₹0 with no offers, coupons or banners, and stays on', async () => {
    await expect(
      errorCode(service.updatePlan('sa', 'free', { priceMonthly: 9900 }, null)),
    ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
    await expect(
      errorCode(service.updatePlan('sa', 'free', { isActive: false }, null)),
    ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
    expect(db.plan.update).not.toHaveBeenCalled();
  });

  it('a new price clears the Razorpay plan, so new subscriptions get the new price', async () => {
    const plan = { code: 'basic', priceMonthly: 49900, razorpayPlanId: 'plan_old' };
    db.plan.findUnique.mockResolvedValue(plan);
    db.plan.update.mockResolvedValue({ ...plan, priceMonthly: 59900, updatedAt: new Date() });
    await service.updatePlan('sa', 'basic', { priceMonthly: 59900 }, null);
    expect(db.plan.update).toHaveBeenCalledWith({
      where: { code: 'basic' },
      data: { priceMonthly: 59900, razorpayPlanId: null },
    });
  });
});
