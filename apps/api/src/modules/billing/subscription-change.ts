import type { Prisma, SubscriptionStatus } from '../../generated/prisma/client';

type Db = Prisma.TransactionClient;

/** What the requester saw, stored in the approval payload (`seen`). */
export interface SubscriptionSeen {
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
}

export type SubscriptionRequestType = 'extend_subscription' | 'cancel_subscription';

/** Statuses a request may still act on when it is approved. */
const STILL_ACTIVE: Record<SubscriptionRequestType, readonly SubscriptionStatus[]> = {
  extend_subscription: ['active', 'past_due'],
  // A checkout that hasn't been paid yet can still be cancelled.
  cancel_subscription: ['active', 'past_due', 'pending'],
};

/**
 * An extend or cancel request is approved later, sometimes days later, and
 * must still be about the shop's current subscription (audit B5). Otherwise
 * an extension could give back a package the shop has since moved down from.
 * Returns why the request no longer fits, or null when it still does:
 * - the subscription ended (or is gone),
 * - it was set to end after the request (extend only),
 * - the shop got a newer subscription of the same kind after the request
 *   (another package, a grant or another extension).
 */
export async function subscriptionChange(
  db: Db,
  subscriptionId: string,
  type: SubscriptionRequestType,
  requestedAt: Date,
  seen?: SubscriptionSeen,
): Promise<string | null> {
  const sub = await db.subscription.findUnique({
    where: { id: subscriptionId },
    select: { id: true, shopId: true, kind: true, status: true, cancelAtPeriodEnd: true },
  });
  if (!sub) return 'The subscription no longer exists.';
  if (!STILL_ACTIVE[type].includes(sub.status)) return `The subscription is ${sub.status} now.`;
  if (type === 'extend_subscription' && seen && !seen.cancelAtPeriodEnd && sub.cancelAtPeriodEnd) {
    return 'The subscription was set to end after the request.';
  }
  const newer = await db.subscription.findFirst({
    where: {
      shopId: sub.shopId,
      kind: sub.kind,
      id: { not: sub.id },
      createdAt: { gt: requestedAt },
      status: { in: ['pending', 'active', 'past_due'] },
    },
    select: { id: true },
  });
  if (newer) return 'The shop has a newer subscription since the request.';
  return null;
}

/** Reads `seen` back from an approval payload (absent on older requests). */
export function seenFromPayload(payload: Record<string, unknown>): SubscriptionSeen | undefined {
  const seen = payload.seen as Partial<SubscriptionSeen> | undefined;
  if (!seen || typeof seen.status !== 'string' || typeof seen.cancelAtPeriodEnd !== 'boolean') {
    return undefined;
  }
  return { status: seen.status, cancelAtPeriodEnd: seen.cancelAtPeriodEnd };
}
