import type { PrismaService } from '../../infra/prisma/prisma.service';

type Db = Pick<PrismaService, 'savedOffer' | 'savedShop'>;

/**
 * Which of these offers the caller saved (U-39); null for guests. Browse adds
 * it to cards after the cache, like `liked` (rule 1: never cache per-user fields).
 */
export async function savedOfferIds(
  db: Db,
  userId: string | undefined,
  offerIds: string[],
): Promise<Set<string> | null> {
  if (!userId) return null;
  if (offerIds.length === 0) return new Set();
  const rows = await db.savedOffer.findMany({
    where: { userId, offerId: { in: offerIds } },
    select: { offerId: true },
  });
  return new Set(rows.map((r) => r.offerId));
}

/** Whether the caller saved this shop (U-39); null for guests. */
export async function shopSaved(
  db: Db,
  userId: string | undefined,
  shopId: string,
): Promise<boolean | null> {
  if (!userId) return null;
  const row = await db.savedShop.findUnique({
    where: { userId_shopId: { userId, shopId } },
    select: { userId: true },
  });
  return row !== null;
}
