import {
  type AdminPackage,
  type AdminPayment,
  type AdminPlan,
  type AdminSubscription,
  type PublicPackage,
  type PublicPlan,
  type ShopPayment,
  type SubscriptionSummary,
  withGst,
} from '@adsapp/shared';
import type { Package, Payment, Plan, Subscription } from '../../generated/prisma/client';

const iso = (d: Date | null) => d?.toISOString() ?? null;

export function toPublicPlan(p: Pick<Plan, 'code' | 'name'>): PublicPlan {
  return { code: p.code, name: p.name };
}

export function toAdminPlan(p: Plan): AdminPlan {
  return {
    ...toPublicPlan(p),
    id: p.id,
    sortOrder: p.sortOrder,
    updatedAt: p.updatedAt.toISOString(),
  };
}

export type PackageRow = Package & { plan: { code: Plan['code'] } };

export function toPublicPackage(p: PackageRow): PublicPackage {
  return {
    code: p.code,
    name: p.name,
    planCode: p.plan.code,
    includesAppointments: p.includesAppointments,
    includesDelivery: p.includesDelivery,
    priceMonthly: p.priceMonthly,
    priceWithGst: withGst(p.priceMonthly),
    buyable: p.isActive && p.plan.code !== 'free' && p.priceMonthly > 0,
    maxOffers: p.maxOffers,
    maxCoupons: p.maxCoupons,
    maxBanners: p.maxBanners,
    maxStaff: p.maxStaff,
    maxShopVideos: p.maxShopVideos,
    maxAppointmentQueues: p.maxAppointmentQueues,
    priorityRanking: p.priorityRanking,
    notifyFollowers: p.notifyFollowers,
    allInsights: p.allInsights,
    whatsappCreditsMonthly: p.whatsappCreditsMonthly,
    maxItems: p.maxItems,
    maxOrdersMonthly: p.maxOrdersMonthly,
    premiumBadge: p.premiumBadge,
  };
}

export function toAdminPackage(p: PackageRow): AdminPackage {
  return {
    ...toPublicPackage(p),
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
  | 'queuePacks'
  | 'razorpaySubscriptionId'
  | 'currentPeriodStart'
  | 'currentPeriodEnd'
  | 'graceUntil'
  | 'cancelAtPeriodEnd'
  | 'startsAt'
> & {
  plan: { code: Plan['code'] } | null;
  package?: { code: string; name: string } | null;
};

export function toSubscriptionSummary(s: SubscriptionRow): SubscriptionSummary {
  return {
    id: s.id,
    kind: s.kind,
    planCode: s.plan?.code ?? null,
    packageCode: s.package?.code ?? null,
    packageName: s.package?.name ?? null,
    status: s.status,
    amount: s.amount,
    queuePacks: s.queuePacks,
    currentPeriodStart: iso(s.currentPeriodStart),
    currentPeriodEnd: iso(s.currentPeriodEnd),
    graceUntil: iso(s.graceUntil),
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    manual: s.razorpaySubscriptionId === null,
    startsAt: iso(s.startsAt),
  };
}

export function toAdminSubscription(
  s: SubscriptionRow &
    Pick<Subscription, 'activatedAt' | 'cancelledAt' | 'createdAt' | 'remoteCancelPending'> & {
      shop: { id: string; name: string; slug: string };
    },
): AdminSubscription {
  return {
    ...toSubscriptionSummary(s),
    shop: s.shop,
    razorpaySubscriptionId: s.razorpaySubscriptionId,
    remoteCancelPending: s.remoteCancelPending,
    activatedAt: iso(s.activatedAt),
    cancelledAt: iso(s.cancelledAt),
    createdAt: s.createdAt.toISOString(),
  };
}

type PaymentRow = Payment & {
  subscription: {
    plan: { name: string } | null;
    package?: { name: string } | null;
  } | null;
};

export function toShopPayment(p: PaymentRow): ShopPayment {
  return {
    id: p.id,
    purpose: p.purpose,
    description:
      p.purpose === 'banner'
        ? 'Banner slot'
        : p.purpose === 'event'
          ? 'Event post'
          : p.purpose === 'whatsapp_recharge'
            ? `WhatsApp alerts: ${p.whatsappCredits ?? 0} credits`
            : p.subscription?.package
              ? p.subscription.package.name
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
