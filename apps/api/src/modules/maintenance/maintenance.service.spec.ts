import type { PrismaService } from '../../infra/prisma/prisma.service';
import { DELETE_BATCH, deleteInBatches, MaintenanceService } from './maintenance-worker.module';

const DAY = 86_400_000;

/** findMany returns `n` ids once, then none; deleteMany deletes what it is given. */
const table = (n: number) => ({
  findMany: jest
    .fn()
    .mockResolvedValueOnce(Array.from({ length: n }, (_, i) => ({ id: `r${i}` })))
    .mockResolvedValue([]),
  deleteMany: jest.fn((args: { where: { id: { in: unknown[] } } }) =>
    Promise.resolve({ count: args.where.id.in.length }),
  ),
});

describe('MaintenanceService (nightly cleanup)', () => {
  const now = new Date('2026-11-25T21:30:00Z');

  it('keeps the activity log 1 year and sessions a week past expiry', async () => {
    const prisma = { activityLog: table(4), session: table(2), notification: table(0) };
    const service = new MaintenanceService(prisma as unknown as PrismaService);
    await service.cleanup(now);
    expect(prisma.activityLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdAt: { lt: new Date(now.getTime() - 366 * DAY) } },
        take: DELETE_BATCH,
      }),
    );
    expect(prisma.session.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { expiresAt: { lt: new Date(now.getTime() - 7 * DAY) } },
      }),
    );
  });

  it('deletes read notifications older than 90 days; unread ones stay', async () => {
    const prisma = { activityLog: table(4), session: table(2), notification: table(7) };
    const service = new MaintenanceService(prisma as unknown as PrismaService);
    await expect(service.cleanup(now)).resolves.toEqual({
      activityLogs: 4,
      sessions: 2,
      notifications: 7,
    });
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { readAt: { not: null }, createdAt: { lt: new Date(now.getTime() - 90 * DAY) } },
      }),
    );
  });
});

describe('deleteInBatches (LIM-11)', () => {
  it('deletes batch after batch until one comes back short', async () => {
    const full = Array.from({ length: DELETE_BATCH }, (_, i) => ({ id: `a${i}` }));
    const find = jest
      .fn()
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce([{ id: 'last' }]);
    const remove = jest.fn((ids: unknown[]) => Promise.resolve({ count: ids.length }));
    await expect(deleteInBatches(find, remove)).resolves.toBe(2 * DELETE_BATCH + 1);
    expect(find).toHaveBeenCalledTimes(3);
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it('does nothing when there is nothing to delete', async () => {
    const remove = jest.fn();
    await expect(deleteInBatches(() => Promise.resolve([]), remove)).resolves.toBe(0);
    expect(remove).not.toHaveBeenCalled();
  });
});
