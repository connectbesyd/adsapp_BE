import type { AlertService } from '../../infra/alerts/alerts.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { LatePaymentService } from './late-payment.service';
import { type RazorpayClient, RazorpayError } from './razorpay.client';
import type { RemoteCancelService } from './remote-cancel.service';

describe('LatePaymentService (audit B1): payment for a subscription that already ended', () => {
  const prisma = { payment: { findUnique: jest.fn() } };
  const razorpay = { refund: jest.fn() };
  const remoteCancel = { cancel: jest.fn().mockResolvedValue(true) };
  const alerts = { send: jest.fn() };
  const service = new LatePaymentService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    remoteCancel as unknown as RemoteCancelService,
    alerts as unknown as AlertService,
  );
  const sub = { id: 'old', shopId: 's1', status: 'cancelled', razorpaySubscriptionId: 'sub_old' };
  const charge = { razorpayPaymentId: 'pay_1', amount: 58_882 };
  const alertText = () => (alerts.send.mock.calls[0] as string[])[0];

  beforeEach(() => {
    jest.clearAllMocks();
    razorpay.refund.mockResolvedValue({});
    prisma.payment.findUnique.mockResolvedValue({ amount: 58_882, refundedAmount: 0 });
  });

  it('cancels it at Razorpay, refunds the payment in full and alerts the team', async () => {
    await service.reject(sub, charge, true);
    expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_old', false);
    expect(razorpay.refund).toHaveBeenCalledWith('pay_1', 58_882, expect.any(Object));
    expect(alertText()).toMatch(/refunded automatically/);
  });

  it('refunds only what is left, and nothing when it is all refunded', async () => {
    prisma.payment.findUnique.mockResolvedValue({ amount: 58_882, refundedAmount: 8_882 });
    await service.reject(sub, charge, true);
    expect(razorpay.refund).toHaveBeenCalledWith('pay_1', 50_000, expect.any(Object));
    razorpay.refund.mockClear();
    prisma.payment.findUnique.mockResolvedValue({ amount: 58_882, refundedAmount: 58_882 });
    await service.reject(sub, charge, false);
    expect(razorpay.refund).not.toHaveBeenCalled();
  });

  it('never refunds a payment that has a GST invoice (H1 guard)', async () => {
    prisma.payment.findUnique.mockResolvedValue({
      amount: 58_882,
      refundedAmount: 0,
      invoiceNumber: 'ADS/26-27/000004',
    });
    await service.reject(sub, charge, true);
    expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_old', false);
    expect(razorpay.refund).not.toHaveBeenCalled();
    expect(alertText()).toMatch(/GST invoice, so it was kept/);
  });

  it('a refund Razorpay refuses asks the team to refund by hand', async () => {
    razorpay.refund.mockRejectedValue(new RazorpayError(400, 'already refunded'));
    await service.reject(sub, charge, true);
    expect(alertText()).toMatch(/could NOT be refunded/);
  });

  it('Razorpay down: alerts once and rethrows so the webhook (and the refund) is retried', async () => {
    razorpay.refund.mockRejectedValue(new RazorpayError(503, 'down'));
    await expect(service.reject(sub, charge, true)).rejects.toThrow();
    expect(alertText()).toMatch(/not refunded yet/);
  });

  it('a repeated webhook does not alert again', async () => {
    await service.reject(sub, charge, false);
    expect(razorpay.refund).toHaveBeenCalled();
    expect(alerts.send).not.toHaveBeenCalled();
  });

  it('switched on without a payment: cancelled and the team told', async () => {
    await service.reject(sub, null, true);
    expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_old', false);
    expect(razorpay.refund).not.toHaveBeenCalled();
    expect(alertText()).toMatch(/no payment came with it/);
  });
});
