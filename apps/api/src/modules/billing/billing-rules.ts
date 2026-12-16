import { packageRank, type PlanCode } from '@adsapp/shared';

/**
 * Pure billing rules (S-04), kept apart so they are easy to test.
 *
 * What a shop has comes from its subscription rows, never from a flag:
 *  - pending (checkout not finished) and expired give nothing;
 *  - an auto-renewing Razorpay subscription (active or past_due) gives its
 *    package until the paid month ends plus the grace days, so a late renewal
 *    or a failed payment doesn't drop the shop at once;
 *  - a manual grant, or a subscription set to end, gives exactly its paid
 *    period; a subscription cancelled now ends now (currentPeriodEnd is moved).
 * A shop buys one package: a plan level plus Appointments and/or Delivery.
 * When two package rows overlap (just after a switch, or with a manual grant)
 * the higher package gives the plan level, and each of Delivery and
 * Appointments stays on while any paid row includes it.
 */

export type SubStatus = 'pending' | 'active' | 'past_due' | 'cancelled' | 'expired';

export interface SubscriptionFacts {
  id: string;
  kind: 'plan';
  planCode: PlanCode | null;
  status: SubStatus;
  razorpaySubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  graceUntil: Date | null;
  cancelAtPeriodEnd: boolean;
  /** The package bought; absent on rows made before packages. */
  packageId?: string | null;
  includesAppointments?: boolean;
  includesDelivery?: boolean;
  /** Extra appointment queue packs bought with it. */
  queuePacks?: number;
}

const DAY = 86_400_000;

/** Until when this subscription gives its package (null = not at all). */
export function grantEnd(sub: SubscriptionFacts, graceDays: number): Date | null {
  if (!sub.currentPeriodEnd) return null;
  switch (sub.status) {
    case 'pending':
    case 'expired':
      return null;
    case 'cancelled':
      return sub.currentPeriodEnd;
    case 'active':
    case 'past_due':
      if (!sub.razorpaySubscriptionId || sub.cancelAtPeriodEnd) return sub.currentPeriodEnd;
      return sub.graceUntil ?? new Date(sub.currentPeriodEnd.getTime() + graceDays * DAY);
  }
}

export interface EffectiveBilling {
  planCode: PlanCode;
  /** The row giving the plan level and package; null on Free. */
  planSubscriptionId: string | null;
  /** The package of that row; null on Free (and for rows made before packages). */
  packageId: string | null;
  /** Delivery paid until (Shop.deliveryAddonUntil); null = none. */
  deliveryAddonUntil: Date | null;
  /** Appointments paid until (Shop.appointmentsUntil); null = none. */
  appointmentsUntil: Date | null;
  /** Extra queue packs of the row giving the package (Shop.queuePacks); 0 on Free. */
  queuePacks: number;
}

const later = (a: Date | null, b: Date): Date => (a && a > b ? a : b);

export function effectiveBilling(
  subs: SubscriptionFacts[],
  now: Date,
  graceDays: number,
): EffectiveBilling {
  let best: {
    code: PlanCode;
    id: string;
    packageId: string | null;
    rank: number;
    end: Date;
    queuePacks: number;
  } | null = null;
  let deliveryUntil: Date | null = null;
  let appointmentsUntil: Date | null = null;
  for (const sub of subs) {
    const end = grantEnd(sub, graceDays);
    if (!end || end <= now) continue;
    const includesAppointments = sub.includesAppointments ?? false;
    const includesDelivery = sub.includesDelivery ?? false;
    if (includesDelivery) deliveryUntil = later(deliveryUntil, end);
    if (includesAppointments) appointmentsUntil = later(appointmentsUntil, end);
    const code = sub.planCode ?? 'free';
    const rank = packageRank({ planCode: code, includesAppointments, includesDelivery });
    const queuePacks = includesAppointments ? (sub.queuePacks ?? 0) : 0;
    // Same package: more queue packs win, then the later end.
    const better =
      !best ||
      rank > best.rank ||
      (rank === best.rank && queuePacks > best.queuePacks) ||
      (rank === best.rank && queuePacks === best.queuePacks && end > best.end);
    if (better) {
      best = { code, id: sub.id, packageId: sub.packageId ?? null, rank, end, queuePacks };
    }
  }
  return {
    planCode: best?.code ?? 'free',
    planSubscriptionId: best?.id ?? null,
    packageId: best?.packageId ?? null,
    deliveryAddonUntil: deliveryUntil,
    appointmentsUntil,
    queuePacks: best?.queuePacks ?? 0,
  };
}

/** Indian financial year of an instant (April–March, India time): "26-27". */
export function financialYear(at: Date): string {
  const india = new Date(at.getTime() + 330 * 60_000);
  const year = india.getUTCFullYear();
  const start = india.getUTCMonth() >= 3 ? year : year - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** GST invoice number: consecutive per financial year, ≤ 16 characters ("ADS/26-27/000123"). */
export function invoiceNumber(fy: string, n: number): string {
  return `ADS/${fy}/${String(n).padStart(6, '0')}`;
}

/** Unix seconds (Razorpay) → Date. */
export function fromUnix(seconds: number | null | undefined): Date | null {
  return seconds ? new Date(seconds * 1000) : null;
}
