import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { ApprovalRequestsService } from '../approvals/approval-requests.service';
import type { RequestUser } from '../auth/decorators';
import { BillingAdminService } from './billing-admin.service';
import type { BillingSyncService } from './billing-sync.service';
import type { RazorpayClient } from './razorpay.client';
import { applyPackageQueueLimit } from '../appointments/appointment-queues';
import { applyPackageStaffLimit } from '../shops/staff.service';

jest.mock('../shops/staff.service', () => ({ applyPackageStaffLimit: jest.fn() }));
jest.mock('../appointments/appointment-queues', () => ({ applyPackageQueueLimit: jest.fn() }));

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
    package: { findUnique: jest.fn(), update: jest.fn() },
    shop: { findMany: jest.fn() },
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

  const packageRow = (over: Record<string, unknown> = {}) => ({
    id: 'pk1',
    code: 'basic',
    name: 'Basic',
    plan: { code: 'basic' },
    includesAppointments: false,
    includesDelivery: false,
    priceMonthly: 49900,
    razorpayPlanId: 'plan_old',
    isActive: true,
    sortOrder: 10,
    maxOffers: 10,
    maxCoupons: 3,
    maxBanners: 0,
    maxStaff: 1,
    maxShopVideos: 3,
    maxAppointmentQueues: 0,
    priorityRanking: false,
    notifyFollowers: true,
    allInsights: true,
    maxItems: 0,
    maxOrdersMonthly: 0,
    premiumBadge: false,
    whatsappCreditsMonthly: 0,
    updatedAt: new Date(),
    ...over,
  });

  it('items and orders a month only in packages with Delivery; the admin sets both', async () => {
    db.package.findUnique.mockResolvedValue(packageRow());
    for (const input of [{ maxItems: 50 }, { maxOrdersMonthly: 1000 }]) {
      await expect(errorCode(service.updatePackage('sa', 'basic', input, null))).resolves.toBe(
        ErrorCode.VALIDATION_FAILED,
      );
    }
    expect(db.package.update).not.toHaveBeenCalled();

    const delivery = { code: 'basic_delivery', includesDelivery: true, maxItems: 50 };
    db.package.findUnique.mockResolvedValue(packageRow(delivery));
    db.package.update.mockResolvedValue(
      packageRow({ ...delivery, maxItems: 80, maxOrdersMonthly: 1500 }),
    );
    const out = await service.updatePackage(
      'sa',
      'basic_delivery',
      { maxItems: 80, maxOrdersMonthly: 1500 },
      null,
    );
    expect(out).toMatchObject({ maxItems: 80, maxOrdersMonthly: 1500 });
  });

  it('the Premium label is a package flag the admin can switch', async () => {
    db.package.findUnique.mockResolvedValue(packageRow());
    db.package.update.mockResolvedValue(packageRow({ premiumBadge: true }));
    const out = await service.updatePackage('sa', 'basic', { premiumBadge: true }, null);
    expect(out.premiumBadge).toBe(true);
  });

  it('Free stays at ₹0 with no offers, coupons or banners, and stays on', async () => {
    db.package.findUnique.mockResolvedValue(packageRow({ code: 'free', plan: { code: 'free' } }));
    for (const input of [
      { priceMonthly: 9900 },
      { maxOffers: 1 },
      { maxCoupons: 1 },
      { maxBanners: 1 },
      { isActive: false },
    ]) {
      await expect(errorCode(service.updatePackage('sa', 'free', input, null))).resolves.toBe(
        ErrorCode.VALIDATION_FAILED,
      );
    }
    expect(db.package.update).not.toHaveBeenCalled();
  });

  it('only Premium packages can have banners', async () => {
    db.package.findUnique.mockResolvedValue(packageRow());
    await expect(
      errorCode(service.updatePackage('sa', 'basic', { maxBanners: 1 }, null)),
    ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
    expect(db.package.update).not.toHaveBeenCalled();

    db.package.findUnique.mockResolvedValue(
      packageRow({ code: 'premium', plan: { code: 'premium' } }),
    );
    db.package.update.mockResolvedValue(
      packageRow({ code: 'premium', plan: { code: 'premium' }, maxBanners: 5 }),
    );
    await service.updatePackage('sa', 'premium', { maxBanners: 5 }, null);
    expect(db.package.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { maxBanners: 5 } }),
    );
  });

  it('each package has its own limits, set by the super admin, and it is logged', async () => {
    db.package.findUnique.mockResolvedValue(packageRow());
    db.package.update.mockResolvedValue(packageRow({ maxOffers: 15, maxCoupons: 5 }));
    const out = await service.updatePackage('sa', 'basic', { maxOffers: 15, maxCoupons: 5 }, null);
    expect(db.package.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { code: 'basic' }, data: { maxOffers: 15, maxCoupons: 5 } }),
    );
    expect(out).toMatchObject({ maxOffers: 15, maxCoupons: 5 });
    expect(db.activityLog.create).toHaveBeenCalled();
    // Staff and queue limits unchanged: no shop is touched.
    expect(applyPackageStaffLimit).not.toHaveBeenCalled();
    expect(applyPackageQueueLimit).not.toHaveBeenCalled();
  });

  it('appointment queues only in packages with Appointments; a new limit applies to every shop', async () => {
    db.package.findUnique.mockResolvedValue(packageRow());
    await expect(
      errorCode(service.updatePackage('sa', 'basic', { maxAppointmentQueues: 2 }, null)),
    ).resolves.toBe(ErrorCode.VALIDATION_FAILED);
    expect(db.package.update).not.toHaveBeenCalled();

    const appt = {
      code: 'basic_appointments',
      includesAppointments: true,
      maxAppointmentQueues: 3,
    };
    db.package.findUnique.mockResolvedValue(packageRow(appt));
    db.package.update.mockResolvedValue(packageRow({ ...appt, maxAppointmentQueues: 1 }));
    const out = await service.updatePackage(
      'sa',
      'basic_appointments',
      { maxAppointmentQueues: 1 },
      null,
    );
    expect(out.maxAppointmentQueues).toBe(1);
    // One statement for all its shops: the newest queues over the limit stop taking bookings.
    expect(applyPackageQueueLimit).toHaveBeenCalledWith(db, 'pk1');
  });

  it('a new staff limit pauses or brings back staff of every shop on the package', async () => {
    db.package.findUnique.mockResolvedValue(packageRow());
    db.package.update.mockResolvedValue(packageRow({ maxStaff: 0 }));
    await service.updatePackage('sa', 'basic', { maxStaff: 0 }, null);
    // One statement for all its shops, in the same transaction: never a query per shop.
    expect(applyPackageStaffLimit).toHaveBeenCalledTimes(1);
    expect(applyPackageStaffLimit).toHaveBeenCalledWith(db, 'pk1');
    expect(db.shop.findMany).not.toHaveBeenCalled();
  });

  it('a new price clears the Razorpay plan, so new subscriptions get the new price', async () => {
    db.package.findUnique.mockResolvedValue(packageRow());
    db.package.update.mockResolvedValue(packageRow({ priceMonthly: 59900, razorpayPlanId: null }));
    await service.updatePackage('sa', 'basic', { priceMonthly: 59900 }, null);
    expect(db.package.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { priceMonthly: 59900, razorpayPlanId: null } }),
    );
  });

  it('a plan level only takes a new name', async () => {
    db.plan.findUnique.mockResolvedValue({ code: 'starter', name: '5 posts' });
    db.plan.update.mockResolvedValue({
      id: 'pl1',
      code: 'starter',
      name: 'Starter',
      sortOrder: 1,
      updatedAt: new Date(),
    });
    await service.updatePlan('sa', 'starter', { name: 'Starter' }, null);
    expect(db.plan.update).toHaveBeenCalledWith({
      where: { code: 'starter' },
      data: { name: 'Starter' },
    });
  });
});
