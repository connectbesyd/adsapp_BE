import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode, type FollowingList, type FollowState } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { EventsService } from '../analytics/events.service';

/** Follow/unfollow taps per user per hour. */
const FOLLOW_LIMIT = { limit: 120, windowSeconds: 3600 };

/**
 * Following shops (U-12). One tap; the shop's follower count changes in the
 * same transaction (rule 7). Following again or unfollowing twice is a no-op.
 * Only live shops can be followed; unfollowing always works. Followers can mute
 * a shop: they keep following it but get no offer notifications from it.
 */
@Injectable()
export class FollowsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly storage: StorageService,
    private readonly events: EventsService,
  ) {}

  async follow(userId: string, shopId: string): Promise<FollowState> {
    await this.limit(userId);
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { status: true, ownerId: true },
    });
    if (!shop || shop.status !== 'live') {
      throw new AppError(
        ErrorCode.NOT_FOUND,
        'This shop is not on Adsapp right now.',
        HttpStatus.NOT_FOUND,
      );
    }
    if (shop.ownerId === userId) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        "You can't follow your own shop.",
        HttpStatus.FORBIDDEN,
      );
    }
    const { state, created } = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.follow.createMany({
        data: [{ userId, shopId }],
        skipDuplicates: true,
      });
      if (count > 0) {
        await tx.shop.update({ where: { id: shopId }, data: { followerCount: { increment: 1 } } });
      }
      return { state: await this.state(tx, userId, shopId), created: count > 0 };
    });
    if (created) await this.events.record({ shopId, type: 'follow', actorKey: userId });
    return state;
  }

  async unfollow(userId: string, shopId: string): Promise<FollowState> {
    await this.limit(userId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.follow.deleteMany({ where: { userId, shopId } });
      if (count > 0) {
        await tx.$executeRaw`
          UPDATE shops SET follower_count = GREATEST(follower_count - 1, 0)
          WHERE id = ${shopId}::uuid`;
      }
      return this.state(tx, userId, shopId);
    });
  }

  async mute(userId: string, shopId: string, muted: boolean): Promise<FollowState> {
    const { count } = await this.prisma.follow.updateMany({
      where: { userId, shopId },
      data: { muted },
    });
    if (count === 0) {
      throw new AppError(ErrorCode.NOT_FOUND, "You don't follow this shop.", HttpStatus.NOT_FOUND);
    }
    return this.state(this.prisma, userId, shopId);
  }

  /** Followed shops for the profile (U-12), newest first. */
  async list(userId: string): Promise<FollowingList> {
    const rows = await this.prisma.follow.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: { shop: { select: { id: true, slug: true, name: true, logo: true, status: true } } },
    });
    return {
      shops: rows.map((f) => ({
        id: f.shop.id,
        slug: f.shop.slug,
        name: f.shop.name,
        logo: f.shop.logo ? { key: f.shop.logo, url: this.storage.publicUrl(f.shop.logo) } : null,
        isLive: f.shop.status === 'live',
        muted: f.muted,
        followedAt: f.createdAt.toISOString(),
      })),
    };
  }

  private async state(
    db: Pick<PrismaService, 'follow' | 'shop'>,
    userId: string,
    shopId: string,
  ): Promise<FollowState> {
    const [follow, shop] = await Promise.all([
      db.follow.findUnique({
        where: { userId_shopId: { userId, shopId } },
        select: { muted: true },
      }),
      db.shop.findUnique({ where: { id: shopId }, select: { followerCount: true } }),
    ]);
    return {
      following: follow !== null,
      muted: follow?.muted ?? false,
      followerCount: shop?.followerCount ?? 0,
    };
  }

  private limit(userId: string): Promise<void> {
    return this.rateLimit.consume(
      `follow:${userId}`,
      FOLLOW_LIMIT.limit,
      FOLLOW_LIMIT.windowSeconds,
      'Too many follow changes. Try again later.',
    );
  }
}
