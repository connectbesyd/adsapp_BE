import type { CreatorApplication, PlaceRef } from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';

export type ApplicationRow = Prisma.CreatorApplicationGetPayload<object>;

type Ref = { id: string; name: string };

/** Categories in the order the creator picked them. */
export function inOrder(ids: string[], categories: Ref[]): Ref[] {
  return ids.map((id) => categories.find((c) => c.id === id)).filter((c): c is Ref => !!c);
}

export function toApplication(
  row: ApplicationRow,
  categories: Ref[],
  homes: Map<string, PlaceRef>,
): CreatorApplication {
  return {
    id: row.id,
    channelHandle: row.channelHandle,
    channelUrl: row.channelUrl,
    subscribers: row.subscribers,
    home: row.homePincode ? (homes.get(row.homePincode) ?? null) : null,
    categories: inOrder(row.categoryIds, categories),
    bio: row.bio,
    status: row.status,
    rejectReason: row.rejectReason,
    createdAt: row.createdAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
  };
}
