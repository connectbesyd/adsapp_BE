import { PLATFORM_SETTING_DEFAULTS } from '@adsapp/shared';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { SETTINGS_CACHE_MS, SettingsService } from './settings.service';

describe('SettingsService.get (A-09, audit N4)', () => {
  const findMany = jest.fn();
  const tx = { setting: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn() } };
  const prisma = {
    setting: { findMany },
    activityLog: { create: jest.fn() },
    $transaction: jest.fn((fn: (t: unknown) => unknown) =>
      fn({ ...tx, activityLog: { create: jest.fn() } }),
    ),
  };
  let service: SettingsService;

  beforeEach(() => {
    jest.clearAllMocks();
    findMany.mockResolvedValue([]);
    service = new SettingsService(prisma as unknown as PrismaService);
  });

  it('reads the DB once for repeated and parallel calls within 30 s', async () => {
    const t = 1_000_000;
    await Promise.all([service.get(undefined, t), service.get(undefined, t)]);
    await service.get(undefined, t + SETTINGS_CACHE_MS - 1);
    expect(findMany).toHaveBeenCalledTimes(1);
    await service.get(undefined, t + SETTINGS_CACHE_MS);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('falls back to defaults and hands out copies callers can change safely', async () => {
    const a = await service.get();
    expect(a).toEqual(PLATFORM_SETTING_DEFAULTS);
    (a as Record<string, unknown>).graceDays = -1;
    expect(await service.get()).toEqual(PLATFORM_SETTING_DEFAULTS);
  });

  it('a transaction always reads the current rows', async () => {
    await service.get();
    await service.get(tx as never);
    await service.get(tx as never);
    expect(tx.setting.findMany).toHaveBeenCalledTimes(2);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('a failed read is not cached', async () => {
    findMany.mockRejectedValueOnce(new Error('db down'));
    await expect(service.get()).rejects.toThrow('db down');
    await expect(service.get()).resolves.toEqual(PLATFORM_SETTING_DEFAULTS);
  });

  it('saving settings clears the cache on this instance', async () => {
    await service.get();
    await service.update('admin', {}, null);
    await service.get();
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
