import type { PrismaService } from '../../../infra/prisma/prisma.service';

/**
 * The top folders of public images, and the id each folder's second part is:
 * `shops/<shopId>/…`, `events/<userId>/…` (the poster), `reports/<userId>/…`
 * (the reporter).
 */
export const IMAGE_SCOPES = ['shops', 'events', 'reports'] as const;
export type ImageScope = (typeof IMAGE_SCOPES)[number];

/**
 * Every column that stores an image key, for the given owners of one scope.
 * The sweeps keep only files these point to, so a new image column MUST be
 * added here, or its files are deleted. Reads only the given owners' rows
 * (audit LIM-10: never every row of every table).
 */
export async function usedImageKeys(
  prisma: PrismaService,
  scope: ImageScope,
  ownerIds: readonly string[],
): Promise<Set<string>> {
  const keys = new Set<string>();
  const add = (k: string | null) => k && keys.add(k);
  const ids = [...ownerIds];
  if (ids.length === 0) return keys;
  if (scope === 'shops') {
    const [shops, items, offers, banners, reelRequests] = await Promise.all([
      prisma.shop.findMany({
        where: { id: { in: ids } },
        select: { logo: true, signboardPhoto: true, bannerImage: true, photos: true },
      }),
      prisma.item.findMany({
        where: { shopId: { in: ids }, photo: { not: null } },
        select: { photo: true },
      }),
      prisma.offer.findMany({ where: { shopId: { in: ids } }, select: { images: true } }),
      prisma.banner.findMany({ where: { shopId: { in: ids } }, select: { image: true } }),
      prisma.reelRequest.findMany({ where: { shopId: { in: ids } }, select: { images: true } }),
    ]);
    for (const s of shops) [s.logo, s.signboardPhoto, s.bannerImage, ...s.photos].forEach(add);
    items.forEach((i) => add(i.photo));
    offers.forEach((o) => o.images.forEach(add));
    banners.forEach((b) => add(b.image));
    reelRequests.forEach((r) => r.images.forEach(add));
  } else if (scope === 'events') {
    const events = await prisma.localEvent.findMany({
      where: { userId: { in: ids } },
      select: { images: true },
    });
    events.forEach((e) => e.images.forEach(add));
  } else {
    const reports = await prisma.report.findMany({
      where: { reporterId: { in: ids }, photo: { not: null } },
      select: { photo: true },
    });
    reports.forEach((r) => add(r.photo));
  }
  return keys;
}
