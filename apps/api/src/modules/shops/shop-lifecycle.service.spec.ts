import { DEFAULT_SHOP_TIMINGS, ErrorCode } from '@adsapp/shared';
import type { Queue } from 'bullmq';
import type { AppError } from '../../common/errors/app-error';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { type GoLiveJobData, ShopJob } from './jobs/shop-jobs';
import { ShopLifecycleService } from './shop-lifecycle.service';

const complete = {
  status: 'setting_up',
  statusReason: null,
  wizardStep: 5,
  name: 'Ravi Stores',
  categoryId: 'c1',
  areaId: 'a1',
  addressLine: 'MG Road',
  signboardPhoto: 'shops/s1/signboard/x.jpg',
  timings: DEFAULT_SHOP_TIMINGS,
  whatsapp: '+919000000001',
  publishedAt: null,
  wentLiveAt: null,
};

describe('ShopLifecycleService.publish (S-02, rule 3)', () => {
  const shop = { findUniqueOrThrow: jest.fn(), updateMany: jest.fn() };
  const queue = { add: jest.fn() };
  const config = { get: () => 60 };
  const service = new ShopLifecycleService(
    { shop } as unknown as PrismaService,
    queue as unknown as Queue<GoLiveJobData>,
    config as never,
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    shop.findUniqueOrThrow.mockResolvedValue(complete);
    shop.updateMany.mockResolvedValue({ count: 1 });
  });

  it('moves setting_up → going_live and schedules one go-live job after the delay', async () => {
    const card = await service.publish('s1');

    expect(shop.updateMany).toHaveBeenCalledWith({
      where: { id: 's1', status: 'setting_up' },
      data: expect.objectContaining({ status: 'going_live' }) as unknown,
    });
    expect(queue.add).toHaveBeenCalledWith(
      ShopJob.GO_LIVE,
      { shopId: 's1' },
      expect.objectContaining({ delay: 3_600_000, jobId: 'go-live-s1' }),
    );
    expect(card.status).toBe('going_live');
    expect(new Date(card.goLiveAt!).getTime() - new Date(card.publishedAt!).getTime()).toBe(
      3_600_000,
    );
  });

  it('refuses an incomplete shop and lists what is missing', async () => {
    shop.findUniqueOrThrow.mockResolvedValue({ ...complete, signboardPhoto: null });
    const error = await service.publish('s1').catch((e: AppError) => e);
    expect((error as AppError).code).toBe(ErrorCode.SHOP_INCOMPLETE);
    expect((error as AppError).details).toEqual({ missing: ['signboardPhoto'] });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('refuses a second publish, and a suspended shop', async () => {
    shop.findUniqueOrThrow.mockResolvedValue({ ...complete, status: 'going_live' });
    await expect(errorCode(service.publish('s1'))).resolves.toBe(ErrorCode.SHOP_ALREADY_PUBLISHED);
    shop.findUniqueOrThrow.mockResolvedValue({ ...complete, status: 'suspended' });
    await expect(errorCode(service.publish('s1'))).resolves.toBe(ErrorCode.SHOP_SUSPENDED);
    expect(shop.updateMany).not.toHaveBeenCalled();
  });

  it('loses a race to a parallel publish without scheduling a second job', async () => {
    shop.updateMany.mockResolvedValue({ count: 0 });
    await expect(errorCode(service.publish('s1'))).resolves.toBe(ErrorCode.SHOP_ALREADY_PUBLISHED);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('undoes the publish if the job cannot be scheduled', async () => {
    queue.add.mockRejectedValueOnce(new Error('valkey down'));
    await expect(service.publish('s1')).rejects.toThrow('valkey down');
    expect(shop.updateMany).toHaveBeenLastCalledWith({
      where: { id: 's1', status: 'going_live' },
      data: { status: 'setting_up', publishedAt: null, termsAcceptedAt: null },
    });
  });
});
