import { HttpStatus, Injectable } from '@nestjs/common';
import { ErrorCode, type EventGoingState, LIKE_RATE_LIMIT } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';

type Tx = Prisma.TransactionClient;

const notLive = () =>
  new AppError(
    ErrorCode.NOT_FOUND,
    'This event has ended or is not available.',
    HttpStatus.NOT_FOUND,
  );

/**
 * "I'm going" on an event (19 Dec 2026). One mark per user per event; the
 * event's going count changes in the same transaction, so it always equals its
 * rows. Marking twice or unmarking twice is a no-op. Only a live event that
 * hasn't ended can be marked; unmarking always works. The poster may mark
 * their own event (they are going). Only the count is public.
 */
@Injectable()
export class EventGoingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async go(userId: string, eventId: string): Promise<EventGoingState> {
    await this.limit(userId);
    const event = await this.prisma.localEvent.findFirst({
      where: {
        id: eventId,
        status: 'live',
        endsAt: { gt: new Date() },
        user: { status: 'active' },
      },
      select: { id: true },
    });
    if (!event) throw notLive();
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.eventGoing.createMany({
        data: [{ userId, eventId }],
        skipDuplicates: true,
      });
      if (count > 0) {
        await tx.localEvent.update({
          where: { id: eventId },
          data: { goingCount: { increment: 1 } },
        });
      }
      return goingState(tx, userId, eventId);
    });
  }

  async notGoing(userId: string, eventId: string): Promise<EventGoingState> {
    await this.limit(userId);
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.eventGoing.deleteMany({ where: { userId, eventId } });
      if (count > 0) {
        await tx.$executeRaw`
          UPDATE local_events SET going_count = GREATEST(going_count - 1, 0)
          WHERE id = ${eventId}::uuid`;
      }
      return goingState(tx, userId, eventId);
    });
  }

  /** Same pace as likes: a person taps it a few times at most. */
  private limit(userId: string): Promise<void> {
    return this.rateLimit.consume(
      `going:${userId}`,
      LIKE_RATE_LIMIT.limit,
      LIKE_RATE_LIMIT.windowSeconds,
      'You are tapping very fast. Please wait a moment.',
    );
  }
}

async function goingState(tx: Tx, userId: string, eventId: string): Promise<EventGoingState> {
  const [event, row] = await Promise.all([
    tx.localEvent.findUnique({ where: { id: eventId }, select: { goingCount: true } }),
    tx.eventGoing.findUnique({
      where: { userId_eventId: { userId, eventId } },
      select: { userId: true },
    }),
  ]);
  if (!event) throw notLive();
  return { going: row !== null, goingCount: event.goingCount };
}
