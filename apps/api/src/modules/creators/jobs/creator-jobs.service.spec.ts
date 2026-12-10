import type { Redis } from 'ioredis';
import type { SettingsService } from '../../../common/settings/settings.service';
import type { AlertService } from '../../../infra/alerts/alerts.module';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { StorageService } from '../../../infra/storage/storage.module';
import type { NotifierService } from '../../notifications/notifier.service';
import { CreatorJobsService } from './creator-jobs.service';

describe('CreatorJobsService.points (OE-10)', () => {
  const prisma = { $executeRaw: jest.fn(() => Promise.resolve(3)), $queryRaw: jest.fn(() => []) };
  const settings = { get: jest.fn() };
  const service = new CreatorJobsService(
    prisma as unknown as PrismaService,
    settings as unknown as SettingsService,
    {} as NotifierService,
    {} as AlertService,
    {} as StorageService,
    {} as Redis,
  );

  beforeEach(() => jest.clearAllMocks());

  it('does no database work while the creator programme is off', async () => {
    settings.get.mockResolvedValue({ creatorsEnabled: false, pointsWindowDays: 30 });
    await expect(service.points()).resolves.toEqual({ updated: 0, alerts: 0 });
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('recounts points while it is on', async () => {
    settings.get.mockResolvedValue({ creatorsEnabled: true, pointsWindowDays: 30 });
    await expect(service.points()).resolves.toMatchObject({ updated: 3 });
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
