import {
  type Media,
  type OwnerShop,
  type PlaceRef,
  shopTimingsSchema,
  type ShopSocialLinks,
  type ShopStatusCard,
} from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';

export const ownerShopInclude = {
  category: { select: { id: true, name: true, slug: true, icon: true } },
} satisfies Prisma.ShopInclude;

export type OwnerShopRow = Prisma.ShopGetPayload<{ include: typeof ownerShopInclude }>;

/** The four optional link columns → the response's `social`. */
export function toSocialLinks(shop: {
  instagramUrl: string | null;
  facebookUrl: string | null;
  youtubeUrl: string | null;
  linkedinUrl: string | null;
}): ShopSocialLinks {
  return {
    instagram: shop.instagramUrl,
    facebook: shop.facebookUrl,
    youtube: shop.youtubeUrl,
    linkedin: shop.linkedinUrl,
  };
}

export interface LatLng {
  lat: number;
  lng: number;
}

/** DB row → the dashboard/wizard view of the shop. */
export function toOwnerShop(
  shop: OwnerShopRow,
  location: LatLng | null,
  card: ShopStatusCard,
  url: (key: string) => Media,
  delivery: { addonActive: boolean; live: boolean },
  place: PlaceRef | null,
): OwnerShop {
  const media = (key: string | null): Media | null => (key ? url(key) : null);
  const timings = shopTimingsSchema.safeParse(shop.timings);
  return {
    id: shop.id,
    slug: shop.slug,
    name: shop.name,
    description: shop.description,
    category: shop.category,
    place,
    logo: media(shop.logo),
    signboardPhoto: media(shop.signboardPhoto),
    bannerImage: media(shop.bannerImage),
    photos: shop.photos.map((key) => url(key)),
    location,
    addressLine: shop.addressLine,
    landmark: shop.landmark,
    pincode: shop.pincode,
    timings: timings.success ? timings.data : null,
    whatsapp: shop.whatsapp,
    landline: shop.landline,
    social: toSocialLinks(shop),
    planCode: shop.planCode,
    deliveryAddonActive: delivery.addonActive,
    deliveryLive: delivery.live,
    itemsEnabled: delivery.live,
    followerCount: shop.followerCount,
    statusCard: card,
    createdAt: shop.createdAt.toISOString(),
    updatedAt: shop.updatedAt.toISOString(),
  };
}
