import { PLAN_RANK, type PlanCode } from '@adsapp/shared';

/**
 * Pure billing rules (S-04), kept apart so they are easy to test.
 *
 * Which plan a shop has comes from its subscription rows, never from a flag:
 *  - pending (checkout not finished) and expired give nothing;
 *  - an auto-renewing Razorpay subscription (active or past_due) gives its
 *    plan until the paid month ends plus the grace days, so a late renewal
 *    or a failed payment doesn't drop the shop at once;
 *  - a manual grant, or a subscription set to end, gives exactly its paid
 *    period; a subscription cancelled now ends now (currentPeriodEnd is moved).
 * When two plan rows overlap (just after a switch) the higher plan wins.
 */

export type SubStatus = 'pending' | 'active' | 'past_due' | 'cancelled' | 'expired';

export interface SubscriptionFacts {
  id: string;
  kind: 'plan' | 'delivery_addon';
  planCode: PlanCode | null;
  status: SubStatus;
  razorpaySubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  graceUntil: Date | null;
  cancelAtPeriodEnd: boolean;
}

const DAY = 86_400_000;

/** Until when this subscription gives its plan or the add-on (null = not at all). */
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
  /** The row giving the plan; null on Free. */
  planSubscriptionId: string | null;
  /** Delivery add-on paid until (Shop.deliveryAddonUntil); null = none. */
  deliveryAddonUntil: Date | null;
}

export function effectiveBilling(
  subs: SubscriptionFacts[],
  now: Date,
  graceDays: number,
): EffectiveBilling {
  let best: { code: PlanCode; id: string; end: Date } | null = null;
  let addonUntil: Date | null = null;
  for (const sub of subs) {
    const end = grantEnd(sub, graceDays);
    if (!end || end <= now) continue;
    if (sub.kind === 'delivery_addon') {
      if (!addonUntil || end > addonUntil) addonUntil = end;
      continue;
    }
    const code = sub.planCode ?? 'free';
    if (
      !best ||
      PLAN_RANK[code] > PLAN_RANK[best.code] ||
      (PLAN_RANK[code] === PLAN_RANK[best.code] && end > best.end)
    ) {
      best = { code, id: sub.id, end };
    }
  }
  return {
    planCode: best?.code ?? 'free',
    planSubscriptionId: best?.id ?? null,
    deliveryAddonUntil: addonUntil,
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
