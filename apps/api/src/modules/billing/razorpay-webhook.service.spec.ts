import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { EventPaymentsService } from './event-payments.service';
import type { RazorpayClient } from './razorpay.client';
import { RazorpayWebhookService } from './razorpay-webhook.service';
import type { SubscriptionEventsService } from './subscription-events.service';
import type { WhatsappRechargeService } from '../whatsapp/whatsapp-recharge.service';

const body = (event: string, payload: Record<string, unknown>) =>
  Buffer.from(JSON.stringify({ event, payload }));

describe('RazorpayWebhookService (rule 11)', () => {
  let stored: { processedAt: Date | null } | null;
  let valid: boolean;
  const prisma = {
    webhookEvent: {
      findUnique: jest.fn(() => Promise.resolve(stored)),
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    subscription: { findUnique: jest.fn().mockResolvedValue({ id: 'our-sub' }) },
  };
  const events = {
    activate: jest.fn(),
    markPastDue: jest.fn(),
    markCancelled: jest.fn(),
    markExpired: jest.fn(),
    markScheduled: jest.fn(),
    recordFailed: jest.fn(),
    recordRefund: jest.fn(),
  };
  const razorpay = { verifyWebhook: jest.fn(() => valid) };
  const eventPayments = {
    onCaptured: jest.fn().mockResolvedValue(false),
    onFailed: jest.fn().mockResolvedValue(false),
  };
  const whatsappRecharges = {
    onCaptured: jest.fn().mockResolvedValue(false),
    onFailed: jest.fn().mockResolvedValue(false),
  };
  const service = new RazorpayWebhookService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    events as unknown as SubscriptionEventsService,
    eventPayments as unknown as EventPaymentsService,
    whatsappRecharges as unknown as WhatsappRechargeService,
  );
  const subscription = {
    entity: { id: 'sub_1', current_start: 1_764_000_000, current_end: 1_766_592_000 },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    stored = null;
    valid = true;
  });

  it('refuses a bad signature before reading anything', async () => {
    valid = false;
    await expect(
      service
        .handle(body('subscription.charged', {}), 'bad', 'evt_1')
        .catch((e: AppError) => e.code),
    ).resolves.toBe(ErrorCode.PAYMENT_INVALID);
    expect(prisma.webhookEvent.create).not.toHaveBeenCalled();
  });

  it('a charge activates the month and records the payment, then marks the event processed', async () => {
    const payment = {
      entity: {
        id: 'pay_1',
        amount: 59000,
        status: 'captured',
        method: 'upi',
        created_at: 1_764_000_100,
      },
    };
    await service.handle(body('subscription.charged', { subscription, payment }), 'sig', 'evt_1');
    expect(events.activate).toHaveBeenCalledWith(
      'our-sub',
      { start: new Date(1_764_000_000_000), end: new Date(1_766_592_000_000) },
      {
        razorpayPaymentId: 'pay_1',
        amount: 59000,
        method: 'upi',
        paidAt: new Date(1_764_000_100_000),
      },
    );
    expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { processedAt: expect.any(Date) as unknown, error: null } }),
    );
  });

  it('a repeat of a processed event does nothing', async () => {
    stored = { processedAt: new Date() };
    await expect(
      service.handle(body('subscription.charged', { subscription }), 'sig', 'evt_1'),
    ).resolves.toEqual({
      duplicate: true,
    });
    expect(events.activate).not.toHaveBeenCalled();
  });

  it('a failed renewal starts the grace period; a cancel and a completion end it', async () => {
    await service.handle(body('subscription.halted', { subscription }), 'sig', 'evt_2');
    expect(events.markPastDue).toHaveBeenCalledWith('our-sub');
    await service.handle(body('subscription.cancelled', { subscription }), 'sig', 'evt_3');
    expect(events.markCancelled).toHaveBeenCalledWith('our-sub');
    await service.handle(body('subscription.completed', { subscription }), 'sig', 'evt_4');
    expect(events.markExpired).toHaveBeenCalledWith('our-sub');
  });

  it('an authorised checkout for a later start is scheduled (B3)', async () => {
    const later = { entity: { ...subscription.entity, start_at: 1_766_592_000 } };
    await service.handle(
      body('subscription.authenticated', { subscription: later }),
      'sig',
      'evt_5',
    );
    expect(events.markScheduled).toHaveBeenCalledWith('our-sub', new Date(1_766_592_000_000));
    expect(events.activate).not.toHaveBeenCalled();
  });

  it('stores the error and fails, so Razorpay sends it again', async () => {
    events.markPastDue.mockRejectedValueOnce(new Error('db down'));
    await expect(
      service.handle(body('subscription.pending', { subscription }), 'sig', 'evt_5'),
    ).rejects.toThrow('db down');
    expect(prisma.webhookEvent.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { error: 'Error: db down' } }),
    );
  });

  it('sends event-post orders to event payments, and leaves subscriptions alone (U-31)', async () => {
    const order = { id: 'pay_9', order_id: 'order_1', status: 'captured', amount: 11800 };
    eventPayments.onCaptured.mockResolvedValueOnce(true);
    await service.handle(body('payment.captured', { payment: { entity: order } }), 'sig', 'evt_7');
    expect(eventPayments.onCaptured).toHaveBeenCalledWith(order);
    expect(events.activate).not.toHaveBeenCalled();

    eventPayments.onFailed.mockResolvedValueOnce(true);
    await service.handle(body('payment.failed', { payment: { entity: order } }), 'sig', 'evt_8');
    expect(eventPayments.onFailed).toHaveBeenCalledWith(order);
    expect(events.recordFailed).not.toHaveBeenCalled();
  });

  it('records refunds from the payment total', async () => {
    await service.handle(
      body('refund.processed', { payment: { entity: { id: 'pay_1', amount_refunded: 20000 } } }),
      'sig',
      'evt_6',
    );
    expect(events.recordRefund).toHaveBeenCalledWith('pay_1', 20000);
  });
});
