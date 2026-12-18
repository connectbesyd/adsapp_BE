import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type AdminShopDetail,
  type adminShopEditSchema,
  type AdminShopPage,
  type adminShopQuerySchema,
  type newShopsQuerySchema,
  type AdminShopSummary,
  ErrorCode,
  maskEmail,
  maskPhone,
  type NewShops,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { type Env } from '../../config/env.schema';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { placeRefs } from '../places/places.service';
import { StorageService } from '../../infra/storage/storage.module';
import type { RequestUser } from '../auth/decorators';
import { toSubscriptionSummary } from '../billing/billing.mapper';
import { ShopStatusService, type ShopStatusAction } from '../moderation/shop-status.service';
import { shopContacts } from './contact-mask';

type Query = z.output<typeof adminShopQuerySchema>;
type NewShopsQuery = z.output<typeof newShopsQuerySchema>;
type Edit = z.output<typeof adminShopEditSchema>;

const DAY = 86_400_000;

const summaryInclude = {
  owner: { select: { id: true, name: true, phone: true, email: true } },
  category: { select: { id: true, name: true } },
  _count: { select: { reports: { where: { status: 'open' } } } },
} satisfies Prisma.ShopInclude;

type SummaryRow = Prisma.ShopGetPayload<{ include: typeof summaryInclude }>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Shop not found.', HttpStatus.NOT_FOUND);

/**
 * Shops in the admin panel: the new-shops monitor (A-04), the directory
 * (A-05), pause / suspend / restore with a reason (managers and above), and
 * text edits on the owner's request (every admin role, logged). Owner
 * contacts are masked for support (rule 13).
 */
@Injectable()
export class AdminShopsService {
  private readonly goLiveDelayMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly shopStatus: ShopStatusService,
    config: ConfigService<Env, true>,
  ) {
    this.goLiveDelayMs = config.get('SHOP_GO_LIVE_DELAY_MINUTES', { infer: true }) * 60_000;
  }

  async list(actor: RequestUser, q: Query): Promise<AdminShopPage> {
    const inPlace =
      q.district || q.state
        ? (
            await this.prisma.pincode.findMany({
              where: {
                ...(q.district && { district: { equals: q.district, mode: 'insensitive' } }),
                ...(q.state && { state: { equals: q.state, mode: 'insensitive' } }),
              },
              select: { pincode: true },
            })
          ).map((p) => p.pincode)
        : null;
    const pincodes = q.pincode
      ? inPlace
        ? inPlace.filter((p) => p === q.pincode)
        : [q.pincode]
      : inPlace;
    const rows = await this.prisma.shop.findMany({
      where: {
        ...(q.status && { status: q.status }),
        ...(q.plan && { planCode: q.plan }),
        ...(pincodes && { pincode: { in: pincodes } }),
        ...(q.pincodeSuspect !== undefined && { pincodeSuspect: q.pincodeSuspect }),
        ...(q.categoryId && { categoryId: q.categoryId }),
        ...(q.q && {
          OR: [
            { name: { contains: q.q, mode: 'insensitive' } },
            { slug: { contains: q.q.toLowerCase() } },
            { owner: { phone: { contains: q.q.replace(/\s/g, '') } } },
            { owner: { email: { contains: q.q.toLowerCase() } } },
            { referralCode: q.q.toUpperCase() },
          ],
        }),
        ...(q.cursor && { id: { lt: q.cursor } }),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: summaryInclude,
    });
    const page = rows.slice(0, q.limit);
    return {
      shops: await this.summaries(actor, page),
      nextCursor: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
    };
  }

  /**
   * A-04: waiting to go live first, then live in the last 7 days, 50 a page
   * each. `list` asks for the next page of one of them.
   */
  async newShops(actor: RequestUser, q: NewShopsQuery): Promise<NewShops> {
    const since = new Date(Date.now() - 7 * DAY);
    const pageOf = async (
      where: Prisma.ShopWhereInput,
      orderBy: Prisma.ShopOrderByWithRelationInput[],
      cursor: string | undefined,
    ) => {
      const rows = await this.prisma.shop.findMany({
        where,
        orderBy,
        ...(cursor && { cursor: { id: cursor }, skip: 1 }),
        take: q.limit + 1,
        include: summaryInclude,
      });
      const page = rows.slice(0, q.limit);
      return {
        shops: await this.summaries(actor, page),
        next: rows.length > q.limit ? (page[page.length - 1]?.id ?? null) : null,
      };
    };
    const none = { shops: [], next: null };
    const [waiting, recent] = await Promise.all([
      q.list === 'recent'
        ? none
        : pageOf(
            { status: 'going_live' },
            [{ publishedAt: 'asc' }, { id: 'asc' }],
            q.list === 'waiting' ? q.cursor : undefined,
          ),
      q.list === 'waiting'
        ? none
        : pageOf(
            { wentLiveAt: { gte: since } },
            [{ wentLiveAt: 'desc' }, { id: 'desc' }],
            q.list === 'recent' ? q.cursor : undefined,
          ),
    ]);
    return {
      waiting: waiting.shops,
      recent: recent.shops,
      waitingNextCursor: waiting.next,
      recentNextCursor: recent.next,
    };
  }

  async detail(actor: RequestUser, id: string): Promise<AdminShopDetail> {
    const shop = await this.prisma.shop.findUnique({ where: { id }, include: summaryInclude });
    if (!shop) throw notFound();
    const since = new Date(Date.now() - 30 * DAY);
    const now = new Date();
    const [summary] = await this.summaries(actor, [shop]);
    const [subscriptions, liveOffers, items, staff, orders, redemptions, reportsTotal] =
      await Promise.all([
        this.prisma.subscription.findMany({
          where: { shopId: id },
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: { plan: { select: { code: true } } },
        }),
        this.prisma.offer.count({
          where: { shopId: id, status: 'active', validFrom: { lte: now }, validTo: { gt: now } },
        }),
        this.prisma.item.count({ where: { shopId: id } }),
        this.prisma.shopStaff.count({ where: { shopId: id } }),
        this.prisma.order.count({ where: { shopId: id, createdAt: { gte: since } } }),
        this.prisma.couponClaim.count({ where: { shopId: id, redeemedAt: { gte: since } } }),
        this.prisma.report.count({ where: { shopId: id } }),
      ]);
    return {
      ...summary!,
      description: shop.description,
      addressLine: shop.addressLine,
      landmark: shop.landmark,
      pincode: shop.pincode,
      referralCode: shop.referralCode,
      // Support sees the shop's numbers masked, like the owner's (rule 13).
      ...shopContacts(shop, actor.role === 'support'),
      photos: shop.photos.map((k) => this.media(k)!),
      deliveryAddonUntil: shop.deliveryAddonUntil?.toISOString() ?? null,
      deliveryEnabled: shop.deliveryEnabled,
      subscriptions: subscriptions.map(toSubscriptionSummary),
      counts: {
        liveOffers,
        items,
        staff,
        ordersLast30Days: orders,
        redemptionsLast30Days: redemptions,
        reportsTotal,
      },
    };
  }

  async setStatus(
    actor: RequestUser,
    id: string,
    action: ShopStatusAction,
    reason: string | null,
    ip: string | null,
  ): Promise<AdminShopDetail> {
    await this.shopStatus.apply(id, action, reason, { id: actor.id, ip });
    return this.detail(actor, id);
  }

  /** Text fields on the owner's request; the change is logged with old and new values. */
  async edit(
    actor: RequestUser,
    id: string,
    input: Edit,
    ip: string | null,
  ): Promise<AdminShopDetail> {
    if (input.categoryId) {
      const category = await this.prisma.category.findFirst({
        where: { id: input.categoryId, isActive: true },
        select: { id: true },
      });
      if (!category) {
        throw new AppError(
          ErrorCode.CATEGORY_INVALID,
          'Pick an active category.',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
    }
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.shop.findUnique({ where: { id } });
      if (!before) throw notFound();
      await tx.shop.update({ where: { id }, data: input });
      const keys = Object.keys(input) as (keyof Edit)[];
      await logActivity(tx, {
        actorId: actor.id,
        action: 'shop.edit',
        targetType: 'shop',
        targetId: id,
        before: Object.fromEntries(keys.map((k) => [k, before[k] ?? null])),
        after: Object.fromEntries(keys.map((k) => [k, input[k] ?? null])),
        ip,
      });
    });
    return this.detail(actor, id);
  }

  private async summaries(actor: RequestUser, rows: SummaryRow[]): Promise<AdminShopSummary[]> {
    if (rows.length === 0) return [];
    const points = await this.prisma.$queryRaw<{ id: string; lat: number; lng: number }[]>`
      SELECT id, ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng
      FROM shops WHERE id = ANY(${rows.map((r) => r.id)}::uuid[]) AND location IS NOT NULL`;
    const byId = new Map(points.map((p) => [p.id, { lat: p.lat, lng: p.lng }]));
    const places = await placeRefs(
      this.prisma,
      rows.map((r) => r.pincode),
    );
    const masked = actor.role === 'support';
    return rows.map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      status: s.status,
      statusReason: s.statusReason,
      planCode: s.planCode,
      place: s.pincode ? (places.get(s.pincode) ?? null) : null,
      pincodeSuspect: s.pincodeSuspect,
      category: s.category,
      owner: {
        id: s.owner.id,
        name: s.owner.name,
        phone: masked ? maskPhone(s.owner.phone) : s.owner.phone,
        email: masked ? maskEmail(s.owner.email) : s.owner.email,
      },
      signboardPhoto: this.media(s.signboardPhoto),
      location: byId.get(s.id) ?? null,
      followerCount: s.followerCount,
      openReports: s._count.reports,
      publishedAt: s.publishedAt?.toISOString() ?? null,
      goLiveAt:
        s.status === 'going_live' && s.publishedAt
          ? new Date(s.publishedAt.getTime() + this.goLiveDelayMs).toISOString()
          : null,
      wentLiveAt: s.wentLiveAt?.toISOString() ?? null,
      createdAt: s.createdAt.toISOString(),
    }));
  }

  private media(key: string | null) {
    return key ? this.storage.media(key) : null;
  }
}
