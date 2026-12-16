import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { SettingsService } from '../../common/settings/settings.service';
import type { AlertService } from '../../infra/alerts/alerts.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { LocalEventsService } from '../local-events/local-events.service';
import type { NotifierService } from '../notifications/notifier.service';
import { EventPaymentsService } from './event-payments.service';
import type { InvoiceService } from './invoice.service';
import { OrderPaymentsService } from './order-payments.service';
import type { RazorpayClient, RazorpayPayment } from './razorpay.client';
import type { SubscriptionEventsService } from './subscription-events.service';

const DAY = 86_400_000;

describe('EventPaymentsService (U-31, rule 11)', () => {
  let event: Record<string, unknown> | null;
  let locked: { status: string; amount: number; event_id: string | null; user_id: string } | null;
  let toSettle: Record<string, unknown> | null;
  const db = {
    localEvent: {
      findFirst: jest.fn(() => Promise.resolve(event)),
      findUnique: jest.fn(() => Promise.resolve(toSettle)),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    user: { findUnique: jest.fn().mockResolvedValue({ name: 'Anu' }) },
    payment: {
      findFirst: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'pay-row-1' }),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    // The payment row lock, or the event's state (place of supply) from the pincodes.
    $queryRaw: jest.fn((sql: TemplateStringsArray) =>
      Promise.resolve(
        sql.join('').includes('pincodes') ? [{ state: 'Kerala' }] : locked ? [locked] : [],
      ),
    ),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const razorpay = {
    enabled: true,
    keyId: 'rzp_test_key',
    createOrder: jest.fn().mockResolvedValue({ id: 'order_1' }),
    verifyOrderCheckout: jest.fn(() => true),
    fetchPayment: jest.fn(),
    refund: jest.fn(),
  };
  const settings = { get: jest.fn().mockResolvedValue({ eventPrice: 10_000, eventMaxDays: 30 }) };
  const invoices = {
    nextNumber: jest.fn().mockResolvedValue('ADS/26-27/000001'),
    email: jest.fn(),
  };
  const subscriptionEvents = { recordRefund: jest.fn() };
  const events = {
    assertMayPost: jest.fn(),
    assertDates: jest.fn(),
    get: jest.fn().mockResolvedValue({ id: 'e1' }),
  };
  const notifier = { notify: jest.fn() };
  const alerts = { send: jest.fn() };
  const service = new EventPaymentsService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    new OrderPaymentsService(
      prisma as unknown as PrismaService,
      razorpay as unknown as RazorpayClient,
      invoices as unknown as InvoiceService,
    ),
    settings as unknown as SettingsService,
    invoices as unknown as InvoiceService,
    subscriptionEvents as unknown as SubscriptionEventsService,
    events as unknown as LocalEventsService,
    notifier as unknown as NotifierService,
    alerts as unknown as AlertService,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const captured = (extra: Partial<RazorpayPayment> = {}): RazorpayPayment => ({
    id: 'pay_1',
    order_id: 'order_1',
    amount: 11_800,
    amount_refunded: 0,
    status: 'captured',
    method: 'upi',
    captured: true,
    created_at: 1_764_000_000,
    ...extra,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    razorpay.enabled = true;
    event = { id: 'e1', title: 'Onam fair', status: 'draft', endsAt: new Date(Date.now() + DAY) };
    locked = { status: 'created', amount: 11_800, event_id: 'e1', user_id: 'u1' };
    toSettle = {
      id: 'e1',
      title: 'Onam fair',
      status: 'draft',
      endsAt: new Date(Date.now() + DAY),
      user: { status: 'active', canPostEvents: true },
    };
    db.payment.findFirst.mockResolvedValue(null);
  });

  describe('checkout', () => {
    it('charges the admin price + GST, never an amount from the browser', async () => {
      const ticket = await service.checkout('u1', 'e1');
      expect(ticket).toEqual({
        paymentId: 'pay-row-1',
        razorpayOrderId: 'order_1',
        keyId: 'rzp_test_key',
        amount: 11_800,
        currency: 'INR',
        description: 'Event post: Onam fair',
      });
      expect(razorpay.createOrder).toHaveBeenCalledWith({
        amount: 11_800,
        receipt: 'pay-row-1',
        notes: { kind: 'event', paymentId: 'pay-row-1', eventId: 'e1', userId: 'u1' },
      });
      const [created] = db.payment.create.mock.calls[0] as unknown as [{ data: object }];
      expect(created.data).toMatchObject({
        userId: 'u1',
        eventId: 'e1',
        purpose: 'event',
        amount: 11_800,
        gstAmount: 1_800,
        status: 'created',
      });
    });

    it('reuses a recent unpaid order instead of opening another', async () => {
      db.payment.findFirst.mockResolvedValueOnce({ id: 'pay-row-0', razorpayOrderId: 'order_0' });
      const ticket = await service.checkout('u1', 'e1');
      expect(ticket.razorpayOrderId).toBe('order_0');
      expect(razorpay.createOrder).not.toHaveBeenCalled();
    });

    it('only for your own draft, with dates that still fit, once a price is set', async () => {
      event = { ...event, status: 'live' };
      await expect(errorCode(service.checkout('u1', 'e1'))).resolves.toBe(
        ErrorCode.EVENT_STATE_INVALID,
      );
      event = null;
      await expect(errorCode(service.checkout('u2', 'e1'))).resolves.toBe(ErrorCode.NOT_FOUND);

      event = { id: 'e1', title: 'x', status: 'draft', endsAt: new Date(Date.now() + DAY) };
      events.assertDates.mockRejectedValueOnce(new Error('EVENT_DATES_INVALID'));
      await expect(service.checkout('u1', 'e1')).rejects.toThrow('EVENT_DATES_INVALID');

      settings.get.mockResolvedValueOnce({ eventPrice: 0, eventMaxDays: 30 });
      await expect(errorCode(service.checkout('u1', 'e1'))).resolves.toBe(
        ErrorCode.PAYMENTS_UNAVAILABLE,
      );
      razorpay.enabled = false;
      await expect(errorCode(service.checkout('u1', 'e1'))).resolves.toBe(
        ErrorCode.PAYMENTS_UNAVAILABLE,
      );
      expect(razorpay.createOrder).not.toHaveBeenCalled();
    });

    it('marks the payment failed if Razorpay refuses the order', async () => {
      razorpay.createOrder.mockRejectedValueOnce(new Error('Razorpay down'));
      await expect(service.checkout('u1', 'e1')).rejects.toThrow('Razorpay down');
      const [failed] = db.payment.update.mock.calls.at(-1) as unknown as [
        { data: { status: string } },
      ];
      expect(failed.data.status).toBe('failed');
    });
  });

  describe('verify', () => {
    const input = {
      razorpayOrderId: 'order_1',
      razorpayPaymentId: 'pay_1',
      razorpaySignature: 'sig',
    };

    it('refuses a bad signature, or a payment of another order', async () => {
      razorpay.verifyOrderCheckout.mockReturnValueOnce(false);
      await expect(errorCode(service.verify('u1', 'e1', input))).resolves.toBe(
        ErrorCode.PAYMENT_INVALID,
      );
      db.payment.findFirst.mockResolvedValueOnce({ id: 'pay-row-1' });
      razorpay.fetchPayment.mockResolvedValueOnce(captured({ order_id: 'order_other' }));
      await expect(errorCode(service.verify('u1', 'e1', input))).resolves.toBe(
        ErrorCode.PAYMENT_INVALID,
      );
      expect(db.payment.update).not.toHaveBeenCalled();
    });

    it('reads the payment back from Razorpay and makes the event live', async () => {
      db.payment.findFirst.mockResolvedValueOnce({ id: 'pay-row-1' });
      razorpay.fetchPayment.mockResolvedValueOnce(captured());
      await service.verify('u1', 'e1', input);
      expect(db.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay-row-1' },
        data: expect.objectContaining({
          status: 'paid',
          razorpayPaymentId: 'pay_1',
          invoiceNumber: 'ADS/26-27/000001',
          placeOfSupply: 'Kerala',
          buyerName: 'Anu',
        }) as object,
      });
      expect(db.localEvent.updateMany).toHaveBeenCalledWith({
        where: { id: 'e1', status: 'draft' },
        data: expect.objectContaining({ status: 'live' }) as object,
      });
      expect(invoices.email).toHaveBeenCalledWith('pay-row-1');
      expect(notifier.notify).toHaveBeenCalled();
      expect(razorpay.refund).not.toHaveBeenCalled();
    });
  });

  describe('settle', () => {
    it('happens once: a second call (webhook after verify) changes nothing', async () => {
      locked = { status: 'paid', amount: 11_800, event_id: 'e1', user_id: 'u1' };
      await service.settle('pay-row-1', captured());
      expect(db.payment.update).not.toHaveBeenCalled();
      expect(db.localEvent.updateMany).not.toHaveBeenCalled();
      expect(invoices.email).not.toHaveBeenCalled();
    });

    it('refunds everything when the event can no longer go live', async () => {
      toSettle = { ...toSettle, endsAt: new Date(Date.now() - 1000) };
      await service.settle('pay-row-1', captured());
      expect(db.localEvent.updateMany).not.toHaveBeenCalled();
      expect(razorpay.refund).toHaveBeenCalledWith('pay_1', 11_800, {
        reason: 'event_not_posted',
        paymentId: 'pay-row-1',
      });
      expect(subscriptionEvents.recordRefund).toHaveBeenCalledWith('pay_1', 11_800);
    });

    it('refunds when a manager blocked the poster between checkout and payment', async () => {
      toSettle = { ...toSettle, user: { status: 'active', canPostEvents: false } };
      await service.settle('pay-row-1', captured());
      expect(db.localEvent.updateMany).not.toHaveBeenCalled();
      expect(razorpay.refund).toHaveBeenCalled();
    });

    it('refunds when the poster deleted the event before paying', async () => {
      locked = { status: 'created', amount: 11_800, event_id: null, user_id: 'u1' };
      await service.settle('pay-row-1', captured());
      expect(razorpay.refund).toHaveBeenCalled();
    });

    it('alerts the team when the automatic refund fails, so it is never lost', async () => {
      toSettle = { ...toSettle, status: 'live' };
      razorpay.refund.mockRejectedValueOnce(new Error('timeout'));
      await service.settle('pay-row-1', captured());
      expect(alerts.send).toHaveBeenCalledWith(expect.stringContaining('manual refund'));
    });

    it('refuses an amount different from the order', async () => {
      await expect(service.settle('pay-row-1', captured({ amount: 100 }))).rejects.toThrow(
        'expected 11800',
      );
      expect(db.payment.update).not.toHaveBeenCalled();
    });
  });

  it('webhook: handles only event orders, and a failure only marks an open payment', async () => {
    await expect(service.onCaptured(captured({ order_id: null }))).resolves.toBe(false);
    db.payment.findFirst.mockResolvedValueOnce({ id: 'pay-row-1' });
    await expect(service.onFailed(captured({ status: 'failed' }))).resolves.toBe(true);
    expect(db.payment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pay-row-1', status: 'created' } }) as object,
    );
  });

  it('pricing: available only with online payment and a price set', async () => {
    await expect(service.pricing()).resolves.toEqual({
      available: true,
      price: 10_000,
      priceWithGst: 11_800,
      maxDays: 30,
    });
    razorpay.enabled = false;
    await expect(service.pricing()).resolves.toMatchObject({ available: false });
  });
});
