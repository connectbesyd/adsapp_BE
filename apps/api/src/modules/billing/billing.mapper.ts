import {
  type AdminPayment,
  type AdminPlan,
  type AdminSubscription,
  type PublicPlan,
  type ShopPayment,
  type SubscriptionSummary,
  withGst,
} from '@adsapp/shared';
import type { Payment, Plan, Subscription } from '../../generated/prisma/client';

const iso = (d: Date | null) => d?.toISOString() ?? null;

export function toPublicPlan(p: Plan): PublicPlan {
  return {
    code: p.code,
    name: p.name,
    priceMonthly: p.priceMonthly,
    priceWithGst: withGst(p.priceMonthly),
    maxOffers: p.maxOffers,
    maxCoupons: p.maxCoupons,
    maxBanners: p.maxBanners,
    maxStaff: p.maxStaff,
    deliveryAddonAllowed: p.deliveryAddonAllowed,
    priorityRanking: p.priorityRanking,
    notifyFollowers: p.notifyFollowers,
    allInsights: p.allInsights,
  };
}

export function toAdminPlan(p: Plan): AdminPlan {
  return {
    ...toPublicPlan(p),
    id: p.id,
    isActive: p.isActive,
    sortOrder: p.sortOrder,
    razorpayPlanId: p.razorpayPlanId,
    updatedAt: p.updatedAt.toISOString(),
  };
}

type SubscriptionRow = Pick<
  Subscription,
  | 'id'
  | 'kind'
  | 'status'
  | 'amount'
  | 'razorpaySubscriptionId'
  | 'currentPeriodStart'
  | 'currentPeriodEnd'
  | 'graceUntil'
  | 'cancelAtPeriodEnd'
> & { plan: { code: Plan['code'] } | null };

export function toSubscriptionSummary(s: SubscriptionRow): SubscriptionSummary {
  return {
    id: s.id,
    kind: s.kind,
    planCode: s.plan?.code ?? null,
    status: s.status,
    amount: s.amount,
    currentPeriodStart: iso(s.currentPeriodStart),
    currentPeriodEnd: iso(s.currentPeriodEnd),
    graceUntil: iso(s.graceUntil),
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    manual: s.razorpaySubscriptionId === null,
  };
}

export function toAdminSubscription(
  s: SubscriptionRow &
    Pick<Subscription, 'activatedAt' | 'cancelledAt' | 'createdAt'> & {
      shop: { id: string; name: string; slug: string };
    },
): AdminSubscription {
  return {
    ...toSubscriptionSummary(s),
    shop: s.shop,
    razorpaySubscriptionId: s.razorpaySubscriptionId,
    activatedAt: iso(s.activatedAt),
    cancelledAt: iso(s.cancelledAt),
    createdAt: s.createdAt.toISOString(),
  };
}

type PaymentRow = Payment & { subscription: { plan: { name: string } | null } | null };

export function toShopPayment(p: PaymentRow): ShopPayment {
  return {
    id: p.id,
    purpose: p.purpose,
    description:
      p.purpose === 'delivery_addon'
        ? 'Delivery add-on'
        : p.purpose === 'banner'
          ? 'Banner slot'
          : p.purpose === 'event'
            ? 'Event post'
            : `${p.subscription?.plan?.name ?? 'Paid'} plan`,
    status: p.status,
    amount: p.amount,
    gstAmount: p.gstAmount,
    refundedAmount: p.refundedAmount,
    method: p.method,
    invoiceNumber: p.invoiceNumber,
    periodStart: iso(p.periodStart),
    periodEnd: iso(p.periodEnd),
    failureReason: p.failureReason,
    paidAt: iso(p.paidAt),
    createdAt: p.createdAt.toISOString(),
  };
}

export function toAdminPayment(
  p: PaymentRow & {
    shop: { id: string; name: string; slug: string } | null;
    user: { id: string; name: string | null } | null;
  },
): AdminPayment {
  return {
    ...toShopPayment(p),
    shop: p.shop,
    payer: p.purpose === 'event' && p.user ? { id: p.user.id, name: p.user.name } : null,
    eventId: p.eventId,
    subscriptionId: p.subscriptionId,
    razorpayPaymentId: p.razorpayPaymentId,
    refundedAt: iso(p.refundedAt),
  };
}
