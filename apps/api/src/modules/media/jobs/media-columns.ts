import type { PrismaService } from '../../../infra/prisma/prisma.service';

/**
 * Every column that stores an image key. The sweep keeps only files these
 * point to, so a new image column MUST be added here, or its files are deleted.
 */
export async function usedImageKeys(prisma: PrismaService): Promise<Set<string>> {
  const [shops, items, offers, banners, events, reports, reelRequests] = await Promise.all([
    prisma.shop.findMany({
      select: { logo: true, signboardPhoto: true, bannerImage: true, photos: true },
    }),
    prisma.item.findMany({ where: { photo: { not: null } }, select: { photo: true } }),
    prisma.offer.findMany({ select: { images: true } }),
    prisma.banner.findMany({ select: { image: true } }),
    prisma.localEvent.findMany({ select: { images: true } }),
    prisma.report.findMany({ where: { photo: { not: null } }, select: { photo: true } }),
    prisma.reelRequest.findMany({ select: { images: true } }),
  ]);
  const keys = new Set<string>();
  const add = (k: string | null) => k && keys.add(k);
  for (const s of shops) [s.logo, s.signboardPhoto, s.bannerImage, ...s.photos].forEach(add);
  items.forEach((i) => add(i.photo));
  offers.forEach((o) => o.images.forEach(add));
  banners.forEach((b) => add(b.image));
  events.forEach((e) => e.images.forEach(add));
  reports.forEach((r) => add(r.photo));
  reelRequests.forEach((r) => r.images.forEach(add));
  return keys;
}
