import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  BROWSE_PAGE_SIZE,
  type CreatorReelRequestPage,
  type CreatorReelRequestQuery,
  ErrorCode,
  indiaDate,
  type reelRequestInputSchema,
  type ShopReelRequest,
  type ShopReelRequestList,
  type shopUploadSchema,
  type UploadTicket,
  type Media,
  MediaProfile,
} from '@adsapp/shared';
import type { Redis } from 'ioredis';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { SettingsService } from '../../common/settings/settings.service';
import { Prisma, type ReelRequest } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { REDIS } from '../../infra/redis/redis.module';
import { StorageService } from '../../infra/storage/storage.module';
import { point } from '../browse/browse-queries';
import { requireCreator } from '../creators/creator-access';
import { NotifierService } from '../notifications/notifier.service';
import { MediaService } from '../media/media.service';

type Input = z.output<typeof reelRequestInputSchema>;
type Upload = Pick<z.output<typeof shopUploadSchema>, 'contentType' | 'size'>;

const DAY = 86_400_000;
const notFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Reel request not found.', HttpStatus.NOT_FOUND);
const photoPrefix = (shopId: string) => `shops/${shopId}/reel-requests/`;

interface CreatorRow {
  id: string;
  title: string;
  details: string;
  creator_offer: string | null;
  images: string[];
  category_ids: string[];
  ends_at: Date;
  distance_m: number;
  shop_id: string;
  shop_slug: string;
  shop_name: string;
  shop_logo: string | null;
  shop_category: string | null;
  shop_whatsapp: string | null;
  shop_landline: string | null;
}

/**
 * Reel requests (CR-12 – CR-14). The owner (not staff) of a live shop posts
 * one: free, at most `reelRequestMaxOpen` open at a time, ending within
 * `reelRequestMaxDays`; edit, close or delete it; see views and Call /
 * WhatsApp taps. Only active creators see requests of live shops within the
 * radius they pick, nearest first; never in public browse, search or links.
 * Views and taps count once per creator per request per day. Adsapp is not
 * part of any deal.
 */
@Injectable()
export class ReelRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly storage: StorageService,
    private readonly rateLimit: RateLimitService,
    private readonly notifier: NotifierService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly mediaService: MediaService,
  ) {}

  // ─── Shop side ──────────────────────────────────────────────────

  async upload(shopId: string, input: Upload): Promise<UploadTicket> {
    await this.assertOn();
    await this.rateLimit.consume(`reel-request-upload:${shopId}`, 30, 3600);
    return this.mediaService.ticket(photoPrefix(shopId), input.contentType, input.size);
  }

  /** Checks and resizes an uploaded photo; returns the key to send in `images`. */
  async confirmUpload(shopId: string, key: string): Promise<Media> {
    await this.assertOn();
    return this.mediaService.confirm(
      `shop:${shopId}`,
      key,
      photoPrefix(shopId),
      MediaProfile.REEL_REQUEST,
    );
  }

  async list(shopId: string, now = new Date()): Promise<ShopReelRequestList> {
    const s = await this.settings.get();
    const rows = await this.prisma.reelRequest.findMany({
      where: { shopId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const items = await this.views(rows, now);
    return {
      items,
      openCount: items.filter((r) => r.state === 'open').length,
      maxOpen: s.reelRequestMaxOpen,
    };
  }

  async create(shopId: string, input: Input, now = new Date()): Promise<ShopReelRequest> {
    const s = await this.assertOn();
    await this.assertInput(shopId, input, s.reelRequestMaxDays, now);
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
      const shop = await tx.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { status: true },
      });
      if (shop.status !== 'live') {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Reel requests are for shops that are live on Adsapp.',
          HttpStatus.FORBIDDEN,
        );
      }
      const open = await tx.reelRequest.count({
        where: { shopId, status: 'open', endsAt: { gt: now } },
      });
      if (open >= s.reelRequestMaxOpen) {
        throw new AppError(
          ErrorCode.REEL_REQUEST_LIMIT,
          `You can have ${s.reelRequestMaxOpen} open reel requests. Close one first.`,
          HttpStatus.CONFLICT,
          { limit: s.reelRequestMaxOpen },
        );
      }
      return tx.reelRequest.create({ data: { shopId, ...this.fields(input) } });
    });
    return (await this.views([row], now))[0]!;
  }

  async update(
    shopId: string,
    id: string,
    input: Input,
    now = new Date(),
  ): Promise<ShopReelRequest> {
    const s = await this.assertOn();
    const current = await this.prisma.reelRequest.findFirst({ where: { id, shopId } });
    if (!current) throw notFound();
    if (current.status === 'removed') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Adsapp removed this request, so it can no longer be edited.',
        HttpStatus.FORBIDDEN,
      );
    }
    await this.assertInput(shopId, input, s.reelRequestMaxDays, now);
    const row = await this.prisma.reelRequest.update({ where: { id }, data: this.fields(input) });
    return (await this.views([row], now))[0]!;
  }

  async close(shopId: string, id: string): Promise<ShopReelRequest> {
    const { count } = await this.prisma.reelRequest.updateMany({
      where: { id, shopId, status: 'open' },
      data: { status: 'closed' },
    });
    if (count === 0) throw notFound();
    const row = await this.prisma.reelRequest.findUniqueOrThrow({ where: { id } });
    return (await this.views([row], new Date()))[0]!;
  }

  async remove(shopId: string, id: string): Promise<void> {
    const { count } = await this.prisma.reelRequest.deleteMany({ where: { id, shopId } });
    if (count === 0) throw notFound();
  }

  // ─── Creator side ───────────────────────────────────────────────

  async forCreator(userId: string, q: CreatorReelRequestQuery): Promise<CreatorReelRequestPage> {
    await this.assertCreator(userId);
    const p = { lat: q.lat, lng: q.lng };
    const offset = (q.page - 1) * BROWSE_PAGE_SIZE;
    const rows = await this.prisma.$queryRaw<CreatorRow[]>`
      SELECT r.id, r.title, r.details, r.creator_offer, r.images, r.category_ids, r.ends_at,
        ST_Distance(s.location, ${point(p)}) AS distance_m,
        s.id AS shop_id, s.slug AS shop_slug, s.name AS shop_name, s.logo AS shop_logo,
        c.name AS shop_category, s.whatsapp AS shop_whatsapp, s.landline AS shop_landline
      FROM reel_requests r
      JOIN shops s ON s.id = r.shop_id AND s.status = 'live'
      LEFT JOIN categories c ON c.id = s.category_id
      WHERE r.status = 'open' AND r.ends_at > now() AND s.location IS NOT NULL
        AND ST_DWithin(s.location, ${point(p)}, ${q.radiusKm * 1000})
        ${q.categoryId ? Prisma.sql`AND ${q.categoryId}::uuid = ANY(r.category_ids)` : Prisma.empty}
      ORDER BY distance_m, r.created_at DESC
      OFFSET ${offset} LIMIT ${BROWSE_PAGE_SIZE + 1}`;
    const page = rows.slice(0, BROWSE_PAGE_SIZE);
    const categories = await this.categoryNames(page.flatMap((r) => r.category_ids));
    return {
      items: page.map((r) => ({
        id: r.id,
        title: r.title,
        details: r.details,
        creatorOffer: r.creator_offer,
        images: r.images.map((k) => this.media(k)),
        categories: r.category_ids.flatMap((id) => categories.filter((c) => c.id === id)),
        endsAt: r.ends_at.toISOString(),
        distanceM: Math.round(Number(r.distance_m)),
        shop: {
          id: r.shop_id,
          slug: r.shop_slug,
          name: r.shop_name,
          logo: r.shop_logo ? this.media(r.shop_logo) : null,
          category: r.shop_category,
          whatsapp: r.shop_whatsapp,
          phone: r.shop_landline ?? r.shop_whatsapp,
        },
      })),
      page: q.page,
      hasMore: rows.length > BROWSE_PAGE_SIZE,
    };
  }

  /** A creator opened a request: counted once per creator per request per day. */
  async viewed(userId: string, id: string): Promise<void> {
    await this.assertCreator(userId);
    await this.countOnce(`view:${id}:${userId}`, id, 'viewCount');
  }

  /** A Call or WhatsApp tap: counted once per creator per request per day. */
  async contacted(userId: string, id: string): Promise<void> {
    await this.assertCreator(userId);
    await this.countOnce(`tap:${id}:${userId}`, id, 'contactTapCount');
  }

  // ─── Admin (CR-14) ──────────────────────────────────────────────

  async adminRemove(actorId: string, id: string, reason: string, ip: string | null): Promise<void> {
    const request = await this.prisma.$transaction(async (tx) => {
      const before = await tx.reelRequest.findUnique({
        where: { id },
        select: { status: true, title: true, shopId: true, shop: { select: { ownerId: true } } },
      });
      if (!before) throw notFound();
      await tx.reelRequest.update({
        where: { id },
        data: { status: 'removed', statusReason: reason },
      });
      await tx.report.updateMany({
        where: { targetType: 'reel_request', targetId: id, status: 'open' },
        data: {
          status: 'actioned',
          handledById: actorId,
          handledAt: new Date(),
          resolutionNote: reason,
        },
      });
      await logActivity(tx, {
        actorId,
        action: 'reel_request.remove',
        targetType: 'reel_request',
        targetId: id,
        before: { status: before.status },
        after: { status: 'removed', reason },
        ip,
      });
      return before;
    });
    await this.notifier.notify([
      {
        userId: request.shop.ownerId,
        type: 'shop_status',
        shopId: request.shopId,
        title: 'Adsapp removed your reel request',
        body: `"${request.title}": ${reason}`,
        link: '/shop/reel-requests',
      },
    ]);
  }

  // ─── Helpers ────────────────────────────────────────────────────

  private async assertOn() {
    const s = await this.settings.get();
    if (!s.creatorsEnabled || !s.reelRequestsEnabled) {
      throw new AppError(
        ErrorCode.NOT_FOUND,
        'Reel requests are not open yet.',
        HttpStatus.NOT_FOUND,
      );
    }
    return s;
  }

  private async assertCreator(userId: string): Promise<void> {
    const s = await this.settings.get();
    await requireCreator(this.prisma, userId, s.creatorsEnabled && s.reelRequestsEnabled);
  }

  private async assertInput(
    shopId: string,
    input: Input,
    maxDays: number,
    now: Date,
  ): Promise<void> {
    if (input.endsAt <= now || input.endsAt.getTime() > now.getTime() + maxDays * DAY) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        `The request must end within ${maxDays} days.`,
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'endsAt', message: `Within ${maxDays} days` }] },
      );
    }
    await this.mediaService.assertImages(photoPrefix(shopId), input.images, 'images');
    if (input.categoryIds.length > 0) {
      const found = await this.prisma.category.count({ where: { id: { in: input.categoryIds } } });
      if (found !== new Set(input.categoryIds).size) {
        throw new AppError(
          ErrorCode.VALIDATION_FAILED,
          'Pick categories from the list.',
          HttpStatus.BAD_REQUEST,
          { issues: [{ path: 'categoryIds', message: 'Not found' }] },
        );
      }
    }
  }

  private fields(input: Input) {
    return {
      title: input.title,
      details: input.details,
      creatorOffer: input.creatorOffer ?? null,
      images: input.images,
      categoryIds: [...new Set(input.categoryIds)],
      endsAt: input.endsAt,
    };
  }

  private async countOnce(
    key: string,
    id: string,
    field: 'viewCount' | 'contactTapCount',
  ): Promise<void> {
    const exists = await this.prisma.reelRequest.findFirst({
      where: { id, status: 'open', endsAt: { gt: new Date() }, shop: { status: 'live' } },
      select: { id: true },
    });
    if (!exists) throw notFound();
    const first = await this.redis.set(
      `reel-request:${key}:${indiaDate()}`,
      '1',
      'EX',
      2 * 86_400,
      'NX',
    );
    if (first) {
      await this.prisma.reelRequest.update({ where: { id }, data: { [field]: { increment: 1 } } });
    }
  }

  private async views(rows: ReelRequest[], now: Date): Promise<ShopReelRequest[]> {
    const categories = await this.categoryNames(rows.flatMap((r) => r.categoryIds));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      details: r.details,
      creatorOffer: r.creatorOffer,
      images: r.images.map((k) => this.media(k)),
      categories: r.categoryIds.flatMap((id) => categories.filter((c) => c.id === id)),
      endsAt: r.endsAt.toISOString(),
      state: r.status === 'open' && r.endsAt <= now ? 'ended' : r.status,
      views: r.viewCount,
      contactTaps: r.contactTapCount,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  private categoryNames(ids: string[]) {
    return ids.length
      ? this.prisma.category.findMany({
          where: { id: { in: [...new Set(ids)] } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]);
  }

  private media(key: string) {
    return this.storage.media(key);
  }
}
