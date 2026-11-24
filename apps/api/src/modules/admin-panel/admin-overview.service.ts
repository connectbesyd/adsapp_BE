import { Injectable } from '@nestjs/common';
import {
  type AdminCouponClaim,
  type AdminOrder,
  type AdminOverview,
  COUPON_CODE_ALPHABET,
  COUPON_CODE_LENGTH,
  emailSchema,
  indiaDate,
  indiaDayStart,
  type LookupResult,
  maskEmail,
  maskPhone,
  normalizeCouponCode,
  phoneSchema,
} from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import { claimStatus } from '../coupons/claims.service';
import {
  lines,
  orderDetailInclude,
  type OrderDetailRow,
  parseSnapshot,
  timeline,
} from '../orders/order.mapper';

const DAY = 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const adminOrderInclude = {
  ...orderDetailInclude,
  user: { select: { id: true, name: true, phone: true } },
} satisfies Prisma.OrderInclude;

const claimInclude = {
  user: { select: { id: true, name: true, phone: true } },
  shop: { select: { id: true, name: true } },
  redeemedBy: { select: { name: true } },
  coupon: { select: { offer: { select: { id: true, title: true } } } },
} satisfies Prisma.CouponClaimInclude;

const userSelect = {
  id: true,
  name: true,
  phone: true,
  email: true,
  role: true,
  status: true,
  canReport: true,
  lastLoginAt: true,
  createdAt: true,
  shop: { select: { id: true, name: true } },
} satisfies Prisma.UserSelect;

/**
 * The admin overview (A-03) and the order / coupon / user look-up (A-13).
 * Look-up understands an order number ("#10234"), a coupon code (any case,
 * dashes), a phone number, an email or an id. Support sees masked contacts.
 */
@Injectable()
export class AdminOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(now = new Date()): Promise<AdminOverview> {
    const today = indiaDayStart(indiaDate(now));
    const month = indiaDayStart(`${indiaDate(now).slice(0, 8)}01`);
    const week = new Date(now.getTime() + 7 * DAY);
    const p = this.prisma;
    const [
      newShops,
      goingLive,
      live,
      paused,
      suspended,
      active,
      failed,
      expiring,
      revenue,
      ordersToday,
      ordersWaiting,
      claimed,
      redeemed,
      openTickets,
      unassigned,
      openReports,
      approvals,
    ] = await Promise.all([
      p.shop.count({ where: { createdAt: { gte: new Date(now.getTime() - 7 * DAY) } } }),
      p.shop.count({ where: { status: 'going_live' } }),
      p.shop.count({ where: { status: 'live' } }),
      p.shop.count({ where: { status: 'paused' } }),
      p.shop.count({ where: { status: 'suspended' } }),
      p.subscription.count({ where: { status: 'active' } }),
      p.subscription.count({ where: { status: 'past_due' } }),
      p.subscription.count({
        where: {
          status: { in: ['active', 'past_due'] },
          currentPeriodEnd: { gte: now, lte: week },
        },
      }),
      p.payment.aggregate({
        where: {
          status: { in: ['paid', 'refunded', 'partially_refunded'] },
          paidAt: { gte: month },
        },
        _sum: { amount: true, refundedAmount: true },
      }),
      p.order.count({ where: { createdAt: { gte: today } } }),
      p.order.count({ where: { status: 'placed' } }),
      p.couponClaim.count({ where: { createdAt: { gte: today } } }),
      p.couponClaim.count({ where: { redeemedAt: { gte: today } } }),
      p.supportTicket.count({ where: { status: { not: 'resolved' } } }),
      p.supportTicket.count({ where: { status: { not: 'resolved' }, assignedToId: null } }),
      p.report.count({ where: { status: 'open' } }),
      p.approvalRequest.count({ where: { status: 'pending' } }),
    ]);
    return {
      shops: { newLast7Days: newShops, goingLive, live, paused, suspended },
      subscriptions: { active, paymentFailed: failed, expiringIn7Days: expiring },
      revenueThisMonth: (revenue._sum.amount ?? 0) - (revenue._sum.refundedAmount ?? 0),
      ordersToday,
      ordersWaiting,
      couponsClaimedToday: claimed,
      couponsRedeemedToday: redeemed,
      openTickets,
      unassignedTickets: unassigned,
      openReports,
      pendingApprovals: approvals,
    };
  }

  async lookup(actor: RequestUser, raw: string): Promise<LookupResult> {
    const q = raw.trim();
    const orderWhere: Prisma.OrderWhereInput[] = [];
    const claimWhere: Prisma.CouponClaimWhereInput[] = [];
    const userWhere: Prisma.UserWhereInput[] = [];

    const number = /^#?(\d{1,12})$/.exec(q)?.[1];
    if (number) orderWhere.push({ number: BigInt(number) });
    if (UUID.test(q)) {
      orderWhere.push({ id: q });
      claimWhere.push({ id: q });
      userWhere.push({ id: q });
    }
    const code = normalizeCouponCode(q);
    if (
      code.length === COUPON_CODE_LENGTH &&
      [...code].every((c) => COUPON_CODE_ALPHABET.includes(c))
    ) {
      claimWhere.push({ code });
    }
    const phone = phoneSchema.safeParse(q);
    if (phone.success) {
      userWhere.push({ phone: phone.data });
      orderWhere.push({ user: { phone: phone.data } });
      orderWhere.push({ addressSnapshot: { path: ['customerPhone'], equals: phone.data } });
      claimWhere.push({ user: { phone: phone.data } });
    }
    const email = emailSchema.safeParse(q);
    if (email.success && q.includes('@')) {
      userWhere.push({ email: email.data });
      orderWhere.push({ user: { email: email.data } });
      claimWhere.push({ user: { email: email.data } });
    }

    const [orders, claims, users] = await Promise.all([
      orderWhere.length
        ? this.prisma.order.findMany({
            where: { OR: orderWhere },
            orderBy: { createdAt: 'desc' },
            take: 20,
            include: adminOrderInclude,
          })
        : [],
      claimWhere.length
        ? this.prisma.couponClaim.findMany({
            where: { OR: claimWhere },
            orderBy: { createdAt: 'desc' },
            take: 20,
            include: claimInclude,
          })
        : [],
      userWhere.length
        ? this.prisma.user.findMany({
            where: { OR: userWhere, role: { in: ['user', 'owner', 'staff'] } },
            take: 20,
            select: userSelect,
          })
        : [],
    ]);
    const masked = actor.role === 'support';
    const phoneOf = (value: string | null) => (masked ? maskPhone(value) : value);
    return {
      orders: orders.map((o) => toAdminOrder(o, phoneOf)),
      coupons: claims.map((c): AdminCouponClaim => ({
        claimId: c.id,
        code: c.code,
        status: claimStatus(c),
        offer: c.coupon.offer,
        shop: c.shop,
        customer: { id: c.user.id, name: c.user.name, phone: phoneOf(c.user.phone) },
        claimedAt: c.createdAt.toISOString(),
        expiresAt: c.expiresAt.toISOString(),
        redeemedAt: c.redeemedAt?.toISOString() ?? null,
        redeemedBy: c.redeemedBy?.name ?? null,
      })),
      users: users.map((u) => ({
        id: u.id,
        name: u.name,
        phone: phoneOf(u.phone),
        email: masked ? maskEmail(u.email) : u.email,
        role: u.role,
        status: u.status,
        canReport: u.canReport,
        shop: u.shop,
        lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        createdAt: u.createdAt.toISOString(),
      })),
    };
  }
}

function toAdminOrder(
  o: OrderDetailRow & { user: { id: string; name: string | null; phone: string | null } },
  phoneOf: (value: string | null) => string | null,
): AdminOrder {
  const snap = parseSnapshot(o.addressSnapshot);
  return {
    id: o.id,
    number: Number(o.number),
    status: o.status,
    statusReason: o.statusReason,
    shop: { id: o.shop.id, name: o.shop.name },
    customer: {
      id: o.user.id,
      name: snap?.customerName ?? o.user.name,
      phone: phoneOf(snap?.customerPhone ?? o.user.phone),
    },
    items: lines(o),
    subtotal: o.subtotal,
    deliveryFee: o.deliveryFee,
    total: o.total,
    area: snap?.area ?? null,
    timeline: timeline(o),
    createdAt: o.createdAt.toISOString(),
  };
}
