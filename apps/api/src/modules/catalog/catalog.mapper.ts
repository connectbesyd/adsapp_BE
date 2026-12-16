import {
  discountLabel,
  type Item,
  type ItemVariant,
  type Media,
  type OfferState,
  type OwnerOffer,
} from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';

type Url = (key: string) => Media;

export function media(key: string | null, url: Url): Media | null {
  return key ? url(key) : null;
}

export function discountPercent(price: number, offerPrice: number | null): number | null {
  return offerPrice == null ? null : Math.round(((price - offerPrice) / price) * 100);
}

export const itemInclude = {
  variants: { orderBy: { sortOrder: 'asc' } },
} satisfies Prisma.ItemInclude;

export type ItemRow = Prisma.ItemGetPayload<{ include: typeof itemInclude }>;
type VariantRow = ItemRow['variants'][number];

export function toVariant(v: VariantRow): ItemVariant {
  return {
    id: v.id,
    options: v.options,
    label: v.label,
    price: v.price,
    offerPrice: v.offerPrice,
    discountPercent: discountPercent(v.price, v.offerPrice),
    inStock: v.inStock,
  };
}

export function toItem(row: ItemRow, url: Url): Item {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    photo: media(row.photo, url),
    price: row.price,
    offerPrice: row.offerPrice,
    discountPercent: discountPercent(row.price, row.offerPrice),
    isOfferItem: row.offerPrice !== null,
    inStock: row.inStock,
    isHidden: row.isHidden,
    optionNames: row.optionNames,
    variants: row.variants.map(toVariant),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const ownerOfferInclude = {
  items: { select: { item: { select: { id: true, name: true } } } },
  coupon: true,
} satisfies Prisma.OfferInclude;

export type OwnerOfferRow = Prisma.OfferGetPayload<{ include: typeof ownerOfferInclude }>;

/** Stored status + time → what the owner sees (S-08 auto-expiry). */
export function offerState(
  o: { status: string; validFrom: Date; validTo: Date },
  now = new Date(),
): OfferState {
  if (o.status !== 'active') return o.status as OfferState;
  if (now < o.validFrom) return 'scheduled';
  if (now >= o.validTo) return 'expired';
  return 'live';
}

const DAY_MS = 86_400_000;

/**
 * When the cleanup job deletes a post's photos and details (decided 14 Dec
 * 2026): `purgeDays` after it ended and was last changed — the same rule as
 * `OfferPurgeService` (`valid_to` or ended/removed, and `updated_at`, both
 * before the cutoff). Null while the post can still run.
 */
export function offerDeletesAt(
  o: { status: string; validTo: Date; updatedAt: Date },
  purgeDays: number,
  now = new Date(),
): Date | null {
  const stopped = o.status === 'ended' || o.status === 'removed';
  if (!stopped && o.validTo > now) return null;
  const from = stopped
    ? o.updatedAt
    : new Date(Math.max(o.validTo.getTime(), o.updatedAt.getTime()));
  return new Date(from.getTime() + purgeDays * DAY_MS);
}

export function toOwnerOffer(
  row: OwnerOfferRow,
  url: Url,
  purgeDays: number,
  now = new Date(),
): OwnerOffer {
  const c = row.coupon;
  return {
    id: row.id,
    kind: row.kind,
    couponDesign: row.couponDesign,
    title: row.title,
    poster: media(row.images?.[0] ?? null, url),
    images: (row.images ?? []).map((k) => url(k)),
    likeCount: row.likeCount,
    discountType: row.discountType,
    discountValue: row.discountValue,
    buyQty: row.buyQty,
    getQty: row.getQty,
    discountLabel: discountLabel(row),
    terms: row.terms,
    validFrom: row.validFrom.toISOString(),
    validTo: row.validTo.toISOString(),
    state: offerState(row, now),
    statusReason: row.status === 'removed' ? row.statusReason : null,
    items: row.items.map((i) => i.item),
    coupon: c
      ? {
          id: c.id,
          totalLimit: c.totalLimit,
          claimedCount: c.claimedCount,
          redeemedCount: c.redeemedCount,
          remaining: Math.max(0, c.totalLimit - c.claimedCount),
          expiresAt: c.expiresAt.toISOString(),
          isActive: c.isActive,
        }
      : null,
    locked: c?.lockedAt != null,
    deletesAt: offerDeletesAt(row, purgeDays, now)?.toISOString() ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
