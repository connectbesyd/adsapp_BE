import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { NotifierService } from '../notifications/notifier.service';
import type { BillingSyncService } from './billing-sync.service';
import type { InvoiceService } from './invoice.service';
import type { LatePaymentService } from './late-payment.service';
import type { RemoteCancelService } from './remote-cancel.service';
import { SubscriptionEventsService } from './subscription-events.service';

const DAY = 86_400_000;

describe('SubscriptionEventsService: late payments and scheduled packages (audit B1, B3)', () => {
  const tx = {
    subscription: {
      findUniqueOrThrow: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    payment: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const remoteCancel = { cancel: jest.fn().mockResolvedValue(true) };
  const latePayments = { reject: jest.fn() };
  const buyer = {
    buyerName: 'Ravi Stores',
    buyerContact: 'Ravi',
    buyerAddress: 'MG Road, 682001',
    placeOfSupply: 'Kerala',
  };
  const invoices = {
    nextNumber: jest.fn().mockResolvedValue('INV-1'),
    buyer: jest.fn().mockResolvedValue(buyer),
    email: jest.fn(),
  };
  const sync = { sync: jest.fn() };
  const service = new SubscriptionEventsService(
    prisma as unknown as PrismaService,
    remoteCancel as unknown as RemoteCancelService,
    latePayments as unknown as LatePaymentService,
    invoices as unknown as InvoiceService,
    sync as unknown as BillingSyncService,
    {} as SettingsService,
    {} as NotifierService,
  );
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'new',
    shopId: 's1',
    kind: 'plan',
    status: 'pending',
    activatedAt: null,
    razorpaySubscriptionId: 'sub_new',
    ...over,
  });
  const charge = {
    razorpayPaymentId: 'pay_1',
    amount: 58_882,
    method: 'upi',
    paidAt: new Date(),
  };
  const period = { start: new Date(), end: new Date(Date.now() + 30 * DAY) };

  beforeEach(() => {
    jest.clearAllMocks();
    tx.subscription.findMany.mockResolvedValue([]);
    tx.payment.findUnique.mockResolvedValue(null);
    tx.payment.create.mockResolvedValue({ id: 'payment' });
  });

  describe('activate', () => {
    it('never switches a cancelled subscription back on: records the payment without an invoice and rejects it', async () => {
      const late = row({ status: 'cancelled', razorpaySubscriptionId: 'sub_old' });
      tx.subscription.findUniqueOrThrow.mockResolvedValue(late);
      await service.activate('new', period, charge);
      expect(tx.subscription.update).not.toHaveBeenCalled();
      expect(tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ invoiceNumber: null }) as unknown,
        }),
      );
      expect(invoices.nextNumber).not.toHaveBeenCalled();
      expect(invoices.buyer).not.toHaveBeenCalled();
      expect(latePayments.reject).toHaveBeenCalledWith(late, charge, true);
      expect(sync.sync).not.toHaveBeenCalled();
    });

    it('a repeated webhook for the same late payment rejects it without a new alert', async () => {
      tx.subscription.findUniqueOrThrow.mockResolvedValue(row({ status: 'expired' }));
      tx.payment.findUnique.mockResolvedValue({ id: 'payment', status: 'paid' });
      await service.activate('new', period, charge);
      expect(latePayments.reject).toHaveBeenCalledWith(expect.anything(), charge, false);
    });

    it('a retried webhook for a charge already invoiced on a replaced subscription is not refunded (H1)', async () => {
      const old = row({ status: 'cancelled', razorpaySubscriptionId: 'sub_old' });
      tx.subscription.findUniqueOrThrow.mockResolvedValue(old);
      tx.payment.findUnique.mockResolvedValue({
        id: 'payment',
        status: 'paid',
        invoiceNumber: 'ADS/26-27/000004',
      });
      await service.activate('old', period, charge);
      expect(tx.payment.update).not.toHaveBeenCalled();
      // No charge handed over: the subscription is only cancelled at Razorpay, nothing refunded.
      expect(latePayments.reject).toHaveBeenCalledWith(old, null, false);
    });

    it('a first activation ends the plan it replaces and a scheduled package', async () => {
      tx.subscription.findUniqueOrThrow.mockResolvedValue(row());
      tx.subscription.findMany.mockResolvedValue([
        { id: 'cur', razorpaySubscriptionId: 'sub_cur' },
        { id: 'sch', razorpaySubscriptionId: 'sub_sch' },
      ]);
      await service.activate('new', period, charge);
      const [query] = tx.subscription.findMany.mock.calls[0] as unknown[];
      expect(query).toMatchObject({
        where: {
          OR: [
            { status: { in: ['active', 'past_due'] } },
            { status: 'pending', startsAt: { not: null } },
          ],
        },
      });
      expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_cur', false);
      expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_sch', false);
      expect(sync.sync).toHaveBeenCalledWith('s1');
      // The invoice's buyer is frozen with the payment (shop details can change later).
      expect(invoices.buyer).toHaveBeenCalledWith(tx, 's1');
      expect(tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ invoiceNumber: 'INV-1', ...buyer }) as unknown,
        }),
      );
    });
  });

  describe('markScheduled', () => {
    const startsAt = new Date(Date.now() + 10 * DAY);

    it('keeps the row pending with its start, and only now sets the current plan to end at month end', async () => {
      tx.subscription.findUniqueOrThrow.mockResolvedValue(row());
      tx.subscription.findMany.mockResolvedValue([
        { id: 'cur', status: 'active', razorpaySubscriptionId: 'sub_cur' },
        { id: 'sch', status: 'pending', razorpaySubscriptionId: 'sub_sch' },
      ]);
      await service.markScheduled('new', startsAt);
      expect(tx.subscription.update).toHaveBeenCalledWith({
        where: { id: 'new' },
        data: { startsAt },
      });
      expect(tx.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['cur'] } },
        data: { cancelAtPeriodEnd: true },
      });
      expect(tx.subscription.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['sch'] } },
        data: { status: 'cancelled', cancelledAt: expect.any(Date) as unknown },
      });
      expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_cur', true);
      expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_sch', false);
      expect(sync.sync).toHaveBeenCalledWith('s1');
    });

    it('a start within minutes is not a schedule (immediate checkouts are authenticated too)', async () => {
      await service.markScheduled('new', new Date(Date.now() + 60_000));
      await service.markScheduled('new', null);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('authorised after it was dropped: cancelled at Razorpay before its first charge', async () => {
      tx.subscription.findUniqueOrThrow.mockResolvedValue(row({ status: 'cancelled' }));
      await service.markScheduled('new', startsAt);
      expect(tx.subscription.update).not.toHaveBeenCalled();
      expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_new', false);
      expect(sync.sync).not.toHaveBeenCalled();
    });

    it('an active row is left alone (safe to repeat after activation)', async () => {
      tx.subscription.findUniqueOrThrow.mockResolvedValue(row({ status: 'active' }));
      await service.markScheduled('new', startsAt);
      expect(tx.subscription.update).not.toHaveBeenCalled();
      expect(remoteCancel.cancel).not.toHaveBeenCalled();
    });
  });
});
