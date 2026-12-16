import type { Queue } from 'bullmq';
import type { AlertService } from '../../infra/alerts/alerts.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { RazorpayClient } from './razorpay.client';
import { CANCEL_REMOTE_JOB, RemoteCancelService } from './remote-cancel.service';

describe('RemoteCancelService (audit B2)', () => {
  const prisma = { subscription: { updateMany: jest.fn() } };
  const razorpay = { cancelSubscription: jest.fn(), fetchSubscription: jest.fn() };
  const alerts = { send: jest.fn() };
  const queue = { add: jest.fn() };
  const service = new RemoteCancelService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    alerts as unknown as AlertService,
    queue as unknown as Queue,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    razorpay.cancelSubscription.mockResolvedValue({});
  });

  it('cancels at once when Razorpay answers', async () => {
    razorpay.cancelSubscription.mockResolvedValue({});
    await expect(service.cancel('sub_1', true)).resolves.toBe(true);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith('sub_1', true);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('when Razorpay fails: never throws, marks the row and queues one retry job', async () => {
    razorpay.cancelSubscription.mockRejectedValue(new Error('502'));
    await expect(service.cancel('sub_1', false)).resolves.toBe(false);
    expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
      where: { razorpaySubscriptionId: 'sub_1' },
      data: { remoteCancelPending: true },
    });
    expect(queue.add).toHaveBeenCalledWith(
      CANCEL_REMOTE_JOB,
      { razorpaySubscriptionId: 'sub_1', atCycleEnd: false },
      expect.objectContaining({ jobId: 'cancel-remote:sub_1', attempts: 8 }),
    );
  });

  it('the retry cancels and clears the mark', async () => {
    razorpay.fetchSubscription.mockResolvedValue({ status: 'active' });
    await service.retry({ razorpaySubscriptionId: 'sub_1', atCycleEnd: true }, false);
    expect(razorpay.cancelSubscription).toHaveBeenCalledWith('sub_1', true);
    expect(prisma.subscription.updateMany).toHaveBeenCalledWith({
      where: { razorpaySubscriptionId: 'sub_1' },
      data: { remoteCancelPending: false },
    });
  });

  it('already ended at Razorpay counts as done', async () => {
    razorpay.fetchSubscription.mockResolvedValue({ status: 'cancelled' });
    await service.retry({ razorpaySubscriptionId: 'sub_1', atCycleEnd: false }, false);
    expect(razorpay.cancelSubscription).not.toHaveBeenCalled();
    expect(prisma.subscription.updateMany).toHaveBeenCalled();
  });

  it('rethrows for BullMQ to retry; alerts the team only on the last try', async () => {
    razorpay.fetchSubscription.mockRejectedValue(new Error('down'));
    const job = { razorpaySubscriptionId: 'sub_1', atCycleEnd: false };
    await expect(service.retry(job, false)).rejects.toThrow('down');
    expect(alerts.send).not.toHaveBeenCalled();
    await expect(service.retry(job, true)).rejects.toThrow('down');
    expect(alerts.send).toHaveBeenCalledWith(expect.stringContaining('sub_1'));
  });
});
