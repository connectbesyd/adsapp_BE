import type { EventState, Media, MyEvent } from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';

type Url = (key: string) => string;

export const myEventInclude = {
  shop: { select: { id: true, slug: true, name: true, logo: true, status: true } },
  // The payment that made it live (or was refunded), newest first.
  payments: {
    where: { status: { in: ['paid', 'refunded', 'partially_refunded'] } },
    orderBy: { paidAt: 'desc' },
    take: 1,
    select: { id: true, amount: true, status: true, invoiceNumber: true, paidAt: true },
  },
} satisfies Prisma.LocalEventInclude;

export type MyEventRow = Prisma.LocalEventGetPayload<{ include: typeof myEventInclude }>;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Event photo keys are `events/<userId>/<uuid>.<ext>`, so a key proves whose upload it is. */
export function isEventPhotoKey(userId: string, key: string): boolean {
  return new RegExp(`^events/${userId}/${UUID}\\.(?:jpg|png|webp)$`).test(key);
}

/** Stored status + time → what the poster sees: a live or paused event past its end is `ended`. */
export function eventState(e: { status: string; endsAt: Date }, now = new Date()): EventState {
  if (e.status === 'draft' || e.status === 'removed') return e.status;
  if (e.endsAt <= now) return 'ended';
  return e.status as EventState;
}

export function mediaList(keys: string[] | null, url: Url): Media[] {
  return (keys ?? []).map((k) => ({ key: k, url: url(k) }));
}

export function toMyEvent(
  row: MyEventRow,
  location: { lat: number; lng: number } | null,
  url: Url,
  now = new Date(),
): MyEvent {
  const images = mediaList(row.images, url);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    location,
    placeName: row.placeName,
    poster: images[0] ?? null,
    images,
    state: eventState(row, now),
    statusReason: row.status === 'paused' || row.status === 'removed' ? row.statusReason : null,
    likeCount: row.likeCount,
    shop: row.shop
      ? {
          id: row.shop.id,
          slug: row.shop.slug,
          name: row.shop.name,
          logo: row.shop.logo ? { key: row.shop.logo, url: url(row.shop.logo) } : null,
        }
      : null,
    paid: row.status !== 'draft',
    payment: row.payments[0]
      ? {
          id: row.payments[0].id,
          amount: row.payments[0].amount,
          status: row.payments[0].status,
          invoiceNumber: row.payments[0].invoiceNumber,
          paidAt: row.payments[0].paidAt?.toISOString() ?? null,
        }
      : null,
    wentLiveAt: row.wentLiveAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
