import { type Media, type OwnerShop, shopTimingsSchema, type ShopStatusCard } from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';

export const ownerShopInclude = {
  category: { select: { id: true, name: true, slug: true, icon: true } },
  area: { select: { id: true, name: true } },
} satisfies Prisma.ShopInclude;

export type OwnerShopRow = Prisma.ShopGetPayload<{ include: typeof ownerShopInclude }>;

export interface LatLng {
  lat: number;
  lng: number;
}

/** DB row → the dashboard/wizard view of the shop. */
export function toOwnerShop(
  shop: OwnerShopRow,
  location: LatLng | null,
  card: ShopStatusCard,
  url: (key: string) => string,
): OwnerShop {
  const media = (key: string | null): Media | null => (key ? { key, url: url(key) } : null);
  const timings = shopTimingsSchema.safeParse(shop.timings);
  return {
    id: shop.id,
    slug: shop.slug,
    name: shop.name,
    description: shop.description,
    category: shop.category,
    area: shop.area,
    logo: media(shop.logo),
    signboardPhoto: media(shop.signboardPhoto),
    bannerImage: media(shop.bannerImage),
    photos: shop.photos.map((key) => ({ key, url: url(key) })),
    location,
    addressLine: shop.addressLine,
    landmark: shop.landmark,
    pincode: shop.pincode,
    timings: timings.success ? timings.data : null,
    whatsapp: shop.whatsapp,
    landline: shop.landline,
    pickupEnabled: shop.pickupEnabled,
    deliveryEnabled: shop.deliveryEnabled,
    deliveryRadiusM: shop.deliveryRadiusM,
    deliveryFee: shop.deliveryFee,
    minOrderValue: shop.minOrderValue,
    planCode: shop.planCode,
    followerCount: shop.followerCount,
    statusCard: card,
    createdAt: shop.createdAt.toISOString(),
    updatedAt: shop.updatedAt.toISOString(),
  };
}
