import type { Queue } from 'bullmq';
import type { SettingsService } from '../../../common/settings/settings.service';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { OfferPurgeService, PURGE_BATCH } from './offer-purge.service';

const DAY = 86_400_000;

describe('OfferPurgeService (ended posts, decided 14 Dec 2026)', () => {
  const now = new Date('2026-12-14T10:00:00Z');
  const tx = {
    $queryRaw: jest.fn(),
    offerItem: { deleteMany: jest.fn() },
    offerLike: { deleteMany: jest.fn() },
    savedOffer: { deleteMany: jest.fn() },
    offer: { updateMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)) };
  const settings = { get: jest.fn().mockResolvedValue({ offerPurgeDays: 7 }) };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const service = new OfferPurgeService(
    prisma as unknown as PrismaService,
    settings as unknown as SettingsService,
    queue as unknown as Queue,
  );

  beforeEach(() => jest.clearAllMocks());

  it('clears photos, terms, linked items, likes and saves; keeps the row for Insights', async () => {
    tx.$queryRaw.mockResolvedValueOnce([
      { id: 'o1', shop_id: 's1' },
      { id: 'o2', shop_id: 's1' },
      { id: 'o3', shop_id: 's2' },
    ]);
    await expect(service.purge(now)).resolves.toEqual({ offers: 3, shops: 2 });
    // Due = ended (or past its end) and unchanged for offerPurgeDays.
    const cutoff = new Date(now.getTime() - 7 * DAY);
    expect(tx.$queryRaw.mock.calls[0]).toContainEqual(cutoff);
    const these = { offerId: { in: ['o1', 'o2', 'o3'] } };
    expect(tx.offerItem.deleteMany).toHaveBeenCalledWith({ where: these });
    expect(tx.offerLike.deleteMany).toHaveBeenCalledWith({ where: these });
    expect(tx.savedOffer.deleteMany).toHaveBeenCalledWith({ where: these });
    expect(tx.offer.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['o1', 'o2', 'o3'] }, status: { not: 'removed' } },
      data: { images: [], terms: null, purgedAt: now, status: 'ended' },
    });
    // A removed post stays removed.
    expect(tx.offer.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['o1', 'o2', 'o3'] }, status: 'removed' },
      data: { images: [], terms: null, purgedAt: now },
    });
    // Each shop's unused photo files go with one owner sweep.
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(queue.add).toHaveBeenCalledWith(
      'media.sweep-owner',
      { folder: 'shops/s1/' },
      expect.objectContaining({ jobId: 'sweep-owner__shops__s1' }),
    );
  });

  it('goes batch after batch until one comes back short', async () => {
    const full = Array.from({ length: PURGE_BATCH }, (_, n) => ({ id: `o${n}`, shop_id: 's1' }));
    tx.$queryRaw.mockResolvedValueOnce(full).mockResolvedValueOnce([{ id: 'x', shop_id: 's1' }]);
    await expect(service.purge(now)).resolves.toEqual({ offers: PURGE_BATCH + 1, shops: 1 });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it('does nothing when no post is due', async () => {
    tx.$queryRaw.mockResolvedValueOnce([]);
    await expect(service.purge(now)).resolves.toEqual({ offers: 0, shops: 0 });
    expect(tx.offer.updateMany).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });
});
