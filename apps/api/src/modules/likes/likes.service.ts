import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode, LIKE_RATE_LIMIT, type LikeState } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';

type Tx = Prisma.TransactionClient;

const notLive = () =>
  new AppError(
    ErrorCode.NOT_FOUND,
    'This offer has ended or is not available.',
    HttpStatus.NOT_FOUND,
  );
const eventNotLive = () =>
  new AppError(
    ErrorCode.NOT_FOUND,
    'This event has ended or is not available.',
    HttpStatus.NOT_FOUND,
  );
const ownPost = (message: string) =>
  new AppError(ErrorCode.FORBIDDEN, message, HttpStatus.FORBIDDEN);

/**
 * Likes (U-29). One like per user per post; the post's like count changes in
 * the same transaction, so it always equals its like rows. Liking twice or
 * unliking twice is a no-op. Only live posts can be liked; unliking always
 * works. Owners can't like their own shop's offers and posters can't like
 * their own events (staff can't reach these routes at all). Daily like totals for the charts are counted from the rows.
 */
@Injectable()
export class LikesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async likeOffer(userId: string, offerId: string): Promise<LikeState> {
    await this.limit(userId);
    const now = new Date();
    const offer = await this.prisma.offer.findFirst({
      where: {
        id: offerId,
        status: 'active',
        validFrom: { lte: now },
        validTo: { gt: now },
        shop: { status: 'live' },
      },
      select: { shop: { select: { ownerId: true } } },
    });
    if (!offer) throw notLive();
    if (offer.shop.ownerId === userId) throw ownPost("You can't like your own shop's offers.");
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.offerLike.createMany({
        data: [{ userId, offerId }],
        skipDuplicates: true,
      });
      if (count > 0) {
        await tx.offer.update({ where: { id: offerId }, data: { likeCount: { increment: 1 } } });
      }
      return offerState(tx, userId, offerId);
    });
  }

  async unlikeOffer(userId: string, offerId: string): Promise<LikeState> {
    await this.limit(userId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.offerLike.deleteMany({ where: { userId, offerId } });
      if (count > 0) {
        await tx.$executeRaw`
          UPDATE offers SET like_count = GREATEST(like_count - 1, 0) WHERE id = ${offerId}::uuid`;
      }
      return offerState(tx, userId, offerId);
    });
  }

  async likeEvent(userId: string, eventId: string): Promise<LikeState> {
    await this.limit(userId);
    const event = await this.prisma.localEvent.findFirst({
      where: {
        id: eventId,
        status: 'live',
        endsAt: { gt: new Date() },
        user: { status: 'active' },
      },
      select: { userId: true },
    });
    if (!event) throw eventNotLive();
    if (event.userId === userId) throw ownPost("You can't like your own event.");
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.eventLike.createMany({
        data: [{ userId, eventId }],
        skipDuplicates: true,
      });
      if (count > 0) {
        await tx.localEvent.update({
          where: { id: eventId },
          data: { likeCount: { increment: 1 } },
        });
      }
      return eventState(tx, userId, eventId);
    });
  }

  async unlikeEvent(userId: string, eventId: string): Promise<LikeState> {
    await this.limit(userId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.eventLike.deleteMany({ where: { userId, eventId } });
      if (count > 0) {
        await tx.$executeRaw`
          UPDATE local_events SET like_count = GREATEST(like_count - 1, 0)
          WHERE id = ${eventId}::uuid`;
      }
      return eventState(tx, userId, eventId);
    });
  }

  private limit(userId: string): Promise<void> {
    return this.rateLimit.consume(
      `like:${userId}`,
      LIKE_RATE_LIMIT.limit,
      LIKE_RATE_LIMIT.windowSeconds,
      'You are liking very fast. Please wait a moment.',
    );
  }
}

async function offerState(tx: Tx, userId: string, offerId: string): Promise<LikeState> {
  const [offer, like] = await Promise.all([
    tx.offer.findUnique({ where: { id: offerId }, select: { likeCount: true } }),
    tx.offerLike.findUnique({
      where: { userId_offerId: { userId, offerId } },
      select: { userId: true },
    }),
  ]);
  if (!offer) throw notLive();
  return { liked: like !== null, likeCount: offer.likeCount };
}

async function eventState(tx: Tx, userId: string, eventId: string): Promise<LikeState> {
  const [event, like] = await Promise.all([
    tx.localEvent.findUnique({ where: { id: eventId }, select: { likeCount: true } }),
    tx.eventLike.findUnique({
      where: { userId_eventId: { userId, eventId } },
      select: { userId: true },
    }),
  ]);
  if (!event) throw eventNotLive();
  return { liked: like !== null, likeCount: event.likeCount };
}
