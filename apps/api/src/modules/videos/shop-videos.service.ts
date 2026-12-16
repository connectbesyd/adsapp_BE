import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type MyVideo,
  type ShopVideoList,
  type shopVideoInputSchema,
  type shopVideoUpdateSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { PlanLimitService, shopVideoSlotsWhere } from '../catalog/plan-limit.service';
import { setVideoLocation, shopPin, toMyVideo, type VideoRow, videosWhere } from './video-queries';
import { YoutubeClient } from './youtube.client';

type ShopVideoInput = z.output<typeof shopVideoInputSchema>;
type ShopVideoUpdate = z.output<typeof shopVideoUpdateSchema>;

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Video not found.', HttpStatus.NOT_FOUND);

/**
 * Shop videos (S-20), owner only: a YouTube Shorts link tagged to the shop and
 * placed at the shop's map pin, shown on the shop page and in the Videos feed.
 * At most `Package.maxShopVideos` live and shown at a time (Free 0); the owner can
 * hide, show or delete one at any time. Same checks, reports and moderation as
 * other videos; no creator approval needed (they rank with 0 points).
 */
@Injectable()
export class ShopVideosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly youtube: YoutubeClient,
    private readonly limits: PlanLimitService,
  ) {}

  async list(shopId: string): Promise<ShopVideoList> {
    const [rows, used, plan] = await Promise.all([
      this.prisma.$queryRaw<VideoRow[]>(
        videosWhere(Prisma.sql`v.shop_id = ${shopId}::uuid AND v.by_shop`),
      ),
      this.prisma.creatorVideo.count({ where: shopVideoSlotsWhere(shopId) }),
      this.limits.limits(this.prisma, shopId),
    ]);
    return { items: rows.map(toMyVideo), used, limit: plan.maxShopVideos };
  }

  async create(shopId: string, ownerId: string, input: ShopVideoInput): Promise<MyVideo> {
    const shop = await this.prisma.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { name: true, status: true },
    });
    const pin = await shopPin(this.prisma, shopId);
    if (!pin) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        'Set your shop’s location first.',
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'location', message: 'No map pin' }] },
      );
    }
    const id = this.youtube.idOf(input.url);
    const yt = await this.youtube.fetch(id);
    const created = await this.prisma
      .$transaction(async (tx) => {
        await this.limits.assertCanAdd(tx, shopId, 'shop_video');
        const row = await tx.creatorVideo.create({
          data: {
            userId: ownerId,
            byShop: true,
            shopId,
            externalId: yt.id,
            title: yt.title,
            thumbnailUrl: yt.thumbnailUrl,
            channelName: yt.channelName,
            channelHandle: yt.channelHandle,
            caption: input.caption ?? null,
            placeName: shop.name,
            checkedAt: new Date(),
          },
          select: { id: true },
        });
        await setVideoLocation(tx, row.id, pin);
        return row.id;
      })
      .catch(duplicate);
    return this.get(shopId, created);
  }

  async update(shopId: string, id: string, input: ShopVideoUpdate): Promise<MyVideo> {
    const current = await this.prisma.creatorVideo.findFirst({
      where: { id, shopId, byShop: true },
      select: { hiddenByOwner: true },
    });
    if (!current) throw notFound();
    await this.prisma.$transaction(async (tx) => {
      // Showing a hidden video again takes a slot.
      if (input.hidden === false && current.hiddenByOwner) {
        await this.limits.assertCanAdd(tx, shopId, 'shop_video', { excludeId: id });
      }
      await tx.creatorVideo.update({
        where: { id },
        data: {
          ...(input.caption !== undefined && { caption: input.caption }),
          ...(input.hidden !== undefined && { hiddenByOwner: input.hidden }),
        },
      });
    });
    return this.get(shopId, id);
  }

  async remove(shopId: string, id: string): Promise<void> {
    const { count } = await this.prisma.creatorVideo.deleteMany({
      where: { id, shopId, byShop: true },
    });
    if (count === 0) throw notFound();
  }

  private async get(shopId: string, id: string): Promise<MyVideo> {
    const [row] = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(Prisma.sql`v.id = ${id}::uuid AND v.shop_id = ${shopId}::uuid`),
    );
    if (!row) throw notFound();
    return toMyVideo(row);
  }
}

function duplicate(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw new AppError(
      ErrorCode.VIDEO_ALREADY_POSTED,
      'This YouTube video is already on Adsapp.',
      HttpStatus.CONFLICT,
      { field: 'url' },
    );
  }
  throw error;
}
