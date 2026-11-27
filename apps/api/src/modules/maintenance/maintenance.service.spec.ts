import type { PrismaService } from '../../infra/prisma/prisma.service';
import { MaintenanceService } from './maintenance-worker.module';

const DAY = 86_400_000;

describe('MaintenanceService (nightly cleanup)', () => {
  const prisma = {
    activityLog: { deleteMany: jest.fn().mockResolvedValue({ count: 4 }) },
    session: { deleteMany: jest.fn().mockResolvedValue({ count: 2 }) },
    notification: { deleteMany: jest.fn().mockResolvedValue({ count: 7 }) },
  };
  const service = new MaintenanceService(prisma as unknown as PrismaService);
  const now = new Date('2026-11-25T21:30:00Z');

  it('keeps the activity log 1 year and sessions a week past expiry', async () => {
    await service.cleanup(now);
    expect(prisma.activityLog.deleteMany).toHaveBeenCalledWith({
      where: { createdAt: { lt: new Date(now.getTime() - 366 * DAY) } },
    });
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: new Date(now.getTime() - 7 * DAY) } },
    });
  });

  it('deletes read notifications older than 90 days; unread ones stay', async () => {
    await expect(service.cleanup(now)).resolves.toEqual({
      activityLogs: 4,
      sessions: 2,
      notifications: 7,
    });
    expect(prisma.notification.deleteMany).toHaveBeenCalledWith({
      where: { readAt: { not: null }, createdAt: { lt: new Date(now.getTime() - 90 * DAY) } },
    });
  });
});
