import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type MyVideo,
  type MyVideoList,
  type UserRole,
  VIDEO_LIMITS,
  type VideoPreview,
  type videoInputSchema,
  type videoUpdateSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { SettingsService } from '../../common/settings/settings.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { activeCreator, creatorRequired } from '../creators/creator-access';
import { assertInIndia } from '../places/places.service';
import { ShopVideosService } from './shop-videos.service';
import { setVideoLocation, toMyVideo, type VideoRow, videosWhere } from './video-queries';
import { YoutubeClient } from './youtube.client';

type VideoInput = z.output<typeof videoInputSchema>;
type VideoUpdate = z.output<typeof videoUpdateSchema>;
type Poster = { id: string; role: UserRole };

const notFound = () => new AppError(ErrorCode.NOT_FOUND, 'Video not found.', HttpStatus.NOT_FOUND);

export function alreadyPosted(): AppError {
  return new AppError(
    ErrorCode.VIDEO_ALREADY_POSTED,
    'This YouTube video is already on Adsapp.',
    HttpStatus.CONFLICT,
    { field: 'url' },
  );
}

/** A unique (platform, external_id) clash means someone posted the same video meanwhile. */
export function duplicateVideo(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw alreadyPosted();
  }
  throw error;
}

/**
 * Posting videos (U-25, U-26, CR-05). Logged-in end users and owners (not
 * staff) paste a YouTube Shorts link; it is checked with YouTube, placed at a
 * point in India, optionally tagged to a live shop, and live at
 * once. Each YouTube video once on Adsapp. With the creator programme on
 * (`creatorsEnabled`) only approved creators post, and only videos from their
 * own approved channel; their reels carry the Paid partnership tick. A video
 * tagged to the owner's own shop is a shop video (S-20) and follows the plan
 * limit. There is no daily posting cap, only an hourly anti-abuse limit.
 */
@Injectable()
export class VideosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly youtube: YoutubeClient,
    private readonly settings: SettingsService,
    private readonly rateLimit: RateLimitService,
    private readonly shopVideos: ShopVideosService,
  ) {}

  /** Checks a link with YouTube before posting. */
  async preview(userId: string, url: string): Promise<VideoPreview> {
    await this.rateLimit.consume(`video-preview:${userId}`, 60, 3600);
    const v = await this.youtube.fetch(this.youtube.idOf(url));
    return {
      youtubeId: v.id,
      title: v.title,
      thumbnailUrl: v.thumbnailUrl,
      channelName: v.channelName,
      channelHandle: v.channelHandle,
    };
  }

  async create(poster: Poster, input: VideoInput): Promise<MyVideo> {
    const creator = await this.assertMayPost(poster.id);
    await this.rateLimit.consume(
      `video-post:${poster.id}`,
      VIDEO_LIMITS.POSTS_PER_HOUR,
      3600,
      'You posted many videos in the last hour. Please try again later.',
    );
    const shopId = input.shopId ? await this.liveShop(input.shopId) : null;
    if (shopId && (await this.ownsShop(poster, shopId))) {
      // A video of the owner's own shop is a shop video: plan limit, shop pin (S-20).
      return this.shopVideos.create(shopId, poster.id, {
        url: input.url,
        caption: input.caption ?? null,
      });
    }

    const id = this.youtube.idOf(input.url);
    await this.assertNew(id);
    const yt = await this.youtube.fetch(id);
    if (creator) assertOwnChannel(yt.channelHandle, creator.channelHandle);
    assertInIndia(input.location);

    const created = await this.prisma
      .$transaction(async (tx) => {
        const row = await tx.creatorVideo.create({
          data: {
            userId: poster.id,
            creatorId: creator?.userId ?? null,
            shopId,
            externalId: yt.id,
            title: yt.title,
            thumbnailUrl: yt.thumbnailUrl,
            channelName: yt.channelName,
            channelHandle: yt.channelHandle,
            caption: input.caption ?? null,
            placeName: input.placeName,
            paidPartnership: input.paidPartnership,
            checkedAt: new Date(),
          },
          select: { id: true },
        });
        await setVideoLocation(tx, row.id, input.location);
        return row.id;
      })
      .catch(duplicateVideo);
    return this.get(poster.id, created);
  }

  /** Caption, place, shop tag and the Paid partnership tick; never the link. */
  async update(poster: Poster, id: string, input: VideoUpdate): Promise<MyVideo> {
    const current = await this.prisma.creatorVideo.findFirst({
      where: { id, userId: poster.id },
      select: { status: true, byShop: true },
    });
    if (!current) throw notFound();
    if (current.byShop) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Edit shop videos from the shop dashboard.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (current.status === 'removed') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Adsapp removed this video, so it can no longer be edited.',
        HttpStatus.FORBIDDEN,
      );
    }
    const shopId = input.shopId ? await this.liveShop(input.shopId) : null;
    if (shopId && (await this.ownsShop(poster, shopId))) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        'Add videos of your own shop from the shop dashboard.',
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'shopId', message: 'Your own shop' }] },
      );
    }
    assertInIndia(input.location);
    await this.prisma.$transaction(async (tx) => {
      await tx.creatorVideo.update({
        where: { id },
        data: {
          shopId,
          caption: input.caption ?? null,
          placeName: input.placeName,
          paidPartnership: input.paidPartnership,
        },
      });
      await setVideoLocation(tx, id, input.location);
    });
    return this.get(poster.id, id);
  }

  async remove(userId: string, id: string): Promise<void> {
    const { count } = await this.prisma.creatorVideo.deleteMany({ where: { id, userId } });
    if (count === 0) throw notFound();
  }

  /** The poster's videos (U-26), newest first, and whether they may post now. */
  async mine(userId: string): Promise<MyVideoList> {
    const rows = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(Prisma.sql`v.user_id = ${userId}::uuid AND NOT v.by_shop`),
    );
    const may = await this.mayPost(userId);
    return { items: rows.map(toMyVideo), canPost: may.ok, reason: may.reason };
  }

  async get(userId: string, id: string): Promise<MyVideo> {
    const [row] = await this.prisma.$queryRaw<VideoRow[]>(
      videosWhere(Prisma.sql`v.id = ${id}::uuid AND v.user_id = ${userId}::uuid`),
    );
    if (!row) throw notFound();
    return toMyVideo(row);
  }

  private async mayPost(
    userId: string,
  ): Promise<{ ok: boolean; reason: 'creator_required' | 'blocked' | null }> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { canPostVideos: true },
    });
    if (!user.canPostVideos) return { ok: false, reason: 'blocked' };
    const { creatorsEnabled } = await this.settings.get();
    if (creatorsEnabled && !(await activeCreator(this.prisma, userId))) {
      return { ok: false, reason: 'creator_required' };
    }
    return { ok: true, reason: null };
  }

  /** The active creator when the programme is on; null before it (anyone may post). */
  private async assertMayPost(userId: string) {
    const may = await this.mayPost(userId);
    if (may.reason === 'blocked') {
      throw new AppError(
        ErrorCode.VIDEO_POSTING_BLOCKED,
        'Adsapp stopped this account from posting videos. Contact support if you think this is a mistake.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (may.reason === 'creator_required') throw creatorRequired();
    const { creatorsEnabled } = await this.settings.get();
    return creatorsEnabled ? activeCreator(this.prisma, userId) : null;
  }

  private async assertNew(externalId: string): Promise<void> {
    const existing = await this.prisma.creatorVideo.findUnique({
      where: { platform_externalId: { platform: 'youtube', externalId } },
      select: { id: true },
    });
    if (existing) throw alreadyPosted();
  }

  private async liveShop(shopId: string): Promise<string> {
    const shop = await this.prisma.shop.findFirst({
      where: { id: shopId, status: 'live' },
      select: { id: true },
    });
    if (!shop) {
      throw new AppError(
        ErrorCode.VALIDATION_FAILED,
        'Tag a shop that is live on Adsapp.',
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'shopId', message: 'Shop not found' }] },
      );
    }
    return shop.id;
  }

  private async ownsShop(poster: Poster, shopId: string): Promise<boolean> {
    if (poster.role !== 'owner') return false;
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { ownerId: true },
    });
    return shop?.ownerId === poster.id;
  }
}

/** CR-05: a creator's reel must come from their approved channel. */
export function assertOwnChannel(videoHandle: string | null, approvedHandle: string | null): void {
  if (!approvedHandle || videoHandle !== approvedHandle) {
    throw new AppError(
      ErrorCode.VIDEO_NOT_FROM_CHANNEL,
      `Post videos from your own channel (${approvedHandle ?? 'your approved channel'}).`,
      HttpStatus.UNPROCESSABLE_ENTITY,
      { field: 'url', channel: videoHandle },
    );
  }
}
