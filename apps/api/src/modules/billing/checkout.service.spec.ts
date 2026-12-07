import { ErrorCode } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { CheckoutService } from './checkout.service';
import type { RazorpayClient } from './razorpay.client';
import type { RemoteCancelService } from './remote-cancel.service';
import type { SubscriptionEventsService } from './subscription-events.service';

const code = (p: Promise<unknown>) => p.then(() => 'ok').catch((e: AppError) => e.code);

describe('CheckoutService (S-04, audit B1)', () => {
  const prisma = {
    subscription: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'new' }),
      update: jest.fn(),
    },
  };
  const razorpay = {
    keyId: 'rzp_key',
    fetchSubscription: jest.fn(),
    createSubscription: jest.fn().mockResolvedValue({ id: 'sub_new', short_url: null }),
  };
  const events = { activate: jest.fn(), markScheduled: jest.fn() };
  const remoteCancel = { cancel: jest.fn().mockResolvedValue(true) };
  const redis = { set: jest.fn(), eval: jest.fn() };
  const service = new CheckoutService(
    prisma as unknown as PrismaService,
    razorpay as unknown as RazorpayClient,
    events as unknown as SubscriptionEventsService,
    remoteCancel as unknown as RemoteCancelService,
    redis as unknown as Redis,
  );
  const input = {
    planId: 'plan_basic',
    packageId: 'pkg_b',
    amount: 58_882,
    razorpayPlanId: 'plan_rzp',
    description: 'Adsapp Basic, monthly',
    notes: { package: 'basic' },
  };
  const unfinished = { id: 'old', razorpaySubscriptionId: 'sub_old', package: { code: 'basic' } };

  beforeEach(() => {
    jest.clearAllMocks();
    redis.set.mockResolvedValue('OK');
    prisma.subscription.findMany.mockResolvedValue([]);
  });

  describe('locked', () => {
    it('runs the work holding the shop lock and frees it after', async () => {
      await expect(service.locked('s1', () => Promise.resolve(7))).resolves.toBe(7);
      expect(redis.set).toHaveBeenCalledWith(
        'billing:checkout:s1',
        expect.any(String),
        'EX',
        60,
        'NX',
      );
      const [, , key, token] = redis.eval.mock.calls[0] as unknown[];
      expect(key).toBe('billing:checkout:s1');
      expect(token).toBe((redis.set.mock.calls[0] as unknown[])[1]);
    });

    it('a second checkout meanwhile (a double click) is CHECKOUT_IN_PROGRESS', async () => {
      redis.set.mockResolvedValue(null);
      const work = jest.fn();
      await expect(code(service.locked('s1', work))).resolves.toBe(ErrorCode.CHECKOUT_IN_PROGRESS);
      expect(work).not.toHaveBeenCalled();
      expect(redis.eval).not.toHaveBeenCalled();
    });

    it('frees the lock when the work fails', async () => {
      await expect(service.locked('s1', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
      expect(redis.eval).toHaveBeenCalled();
    });
  });

  describe('start', () => {
    it('only drops unfinished checkouts, never scheduled packages', async () => {
      await service.start('s1', 'plan', input);
      expect(prisma.subscription.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { shopId: 's1', kind: 'plan', status: 'pending', startsAt: null },
        }),
      );
    });

    it('cancels an earlier unfinished checkout at Razorpay, so its link cannot be paid later', async () => {
      prisma.subscription.findMany.mockResolvedValue([unfinished]);
      razorpay.fetchSubscription.mockResolvedValue({ status: 'created' });
      await expect(service.start('s1', 'plan', input)).resolves.toMatchObject({
        razorpaySubscriptionId: 'sub_new',
      });
      expect(remoteCancel.cancel).toHaveBeenCalledWith('sub_old', false);
      expect(prisma.subscription.update).toHaveBeenCalledWith({
        where: { id: 'old' },
        data: { status: 'cancelled', cancelledAt: expect.any(Date) as unknown },
      });
    });

    it('does not cancel at Razorpay what already ended there', async () => {
      prisma.subscription.findMany.mockResolvedValue([unfinished]);
      razorpay.fetchSubscription.mockResolvedValue({ status: 'expired' });
      await service.start('s1', 'plan', input);
      expect(remoteCancel.cancel).not.toHaveBeenCalled();
      expect(prisma.subscription.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'old' } }),
      );
    });

    it('an earlier checkout paid after all is switched on and no new one opens', async () => {
      prisma.subscription.findMany.mockResolvedValue([unfinished]);
      razorpay.fetchSubscription.mockResolvedValue({
        status: 'active',
        current_start: 1_764_000_000,
        current_end: 1_766_592_000,
      });
      await expect(code(service.start('s1', 'plan', input))).resolves.toBe(
        ErrorCode.CHECKOUT_ALREADY_PAID,
      );
      expect(events.activate).toHaveBeenCalledWith(
        'old',
        { start: new Date(1_764_000_000_000), end: new Date(1_766_592_000_000) },
        null,
      );
      expect(prisma.subscription.create).not.toHaveBeenCalled();
      expect(remoteCancel.cancel).not.toHaveBeenCalled();
    });

    it('an earlier checkout authorised for a later start is kept as scheduled', async () => {
      prisma.subscription.findMany.mockResolvedValue([unfinished]);
      razorpay.fetchSubscription.mockResolvedValue({
        status: 'authenticated',
        start_at: 1_766_592_000,
      });
      prisma.subscription.findUnique.mockResolvedValue({ startsAt: new Date(1_766_592_000_000) });
      await service.start('s1', 'plan', input);
      expect(events.markScheduled).toHaveBeenCalledWith('old', new Date(1_766_592_000_000));
      expect(remoteCancel.cancel).not.toHaveBeenCalled();
      expect(prisma.subscription.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'old' } }),
      );
    });

    it('if Razorpay cannot be asked, no new checkout opens', async () => {
      prisma.subscription.findMany.mockResolvedValue([unfinished]);
      razorpay.fetchSubscription.mockRejectedValue(new Error('timeout'));
      await expect(service.start('s1', 'plan', input)).rejects.toThrow('timeout');
      expect(prisma.subscription.create).not.toHaveBeenCalled();
    });

    it('passes a later start to Razorpay (downgrade or resume)', async () => {
      const startAt = new Date(Date.now() + 10 * 86_400_000);
      await service.start('s1', 'plan', { ...input, startAt });
      expect(razorpay.createSubscription).toHaveBeenCalledWith(
        expect.objectContaining({ startAt: Math.floor(startAt.getTime() / 1000) }),
      );
    });
  });
});
