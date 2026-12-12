import type { PrismaService } from '../../infra/prisma/prisma.service';
import { savedOfferIds, shopSaved } from './saved-lookup';

describe('saved lookups for browse (U-39)', () => {
  const findMany = jest.fn().mockResolvedValue([{ offerId: 'o2' }]);
  const findUnique = jest.fn().mockResolvedValue({ userId: 'u1' });
  const db = {
    savedOffer: { findMany },
    savedShop: { findUnique },
  } as unknown as PrismaService;

  beforeEach(() => jest.clearAllMocks());

  it('guests get null and cause no query', async () => {
    await expect(savedOfferIds(db, undefined, ['o1'])).resolves.toBeNull();
    await expect(shopSaved(db, undefined, 's1')).resolves.toBeNull();
    expect(findMany).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("reads only this page's offers for this user", async () => {
    const saved = await savedOfferIds(db, 'u1', ['o1', 'o2']);
    expect([...(saved ?? [])]).toEqual(['o2']);
    expect(findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', offerId: { in: ['o1', 'o2'] } },
      select: { offerId: true },
    });
  });

  it('an empty page needs no query', async () => {
    await expect(savedOfferIds(db, 'u1', [])).resolves.toEqual(new Set());
    expect(findMany).not.toHaveBeenCalled();
  });

  it('tells whether the shop is saved', async () => {
    await expect(shopSaved(db, 'u1', 's1')).resolves.toBe(true);
    findUnique.mockResolvedValueOnce(null);
    await expect(shopSaved(db, 'u1', 's2')).resolves.toBe(false);
  });
});
