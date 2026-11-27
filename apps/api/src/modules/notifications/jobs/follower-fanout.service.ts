import { Inject, Injectable, Logger } from '@nestjs/common';
import { discountLabel, indiaDate } from '@adsapp/shared';
import type Redis from 'ioredis';
import { SettingsService } from '../../../common/settings/settings.service';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { REDIS } from '../../../infra/redis/redis.module';
import {
  FANOUT_BATCH,
  type FanoutMessage,
  type NotifyFollowersJobData,
} from '../notification-jobs';
import { NotifierService } from '../notifier.service';

/** What the job needs from BullMQ: its data, and a way to save progress. */
export interface FanoutJob {
  data: NotifyFollowersJobData;
  updateData(data: NotifyFollowersJobData): Promise<void>;
}

export type FanoutResult = { sent: number } | { skipped: string };

/**
 * Tells a shop's followers about a new offer, or a coupon added to one
 * (S-10, U-13). Runs in the worker:
 *  1. Checks the offer is live, the shop is live and its plan notifies
 *     followers, then claims the offer (or coupon) with a conditional update,
 *     so it is announced once however often the job runs.
 *  2. Applies the shop's daily cap (admin setting).
 *  3. Writes bell notifications in batches of 500 followers who haven't muted
 *     the shop or turned offer notifications off, and queues push per batch.
 * Progress is saved after every batch, so a retry resumes where it stopped.
 */
@Injectable()
export class FollowerFanoutService {
  private readonly logger = new Logger(FollowerFanoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
    private readonly settings: SettingsService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async run(job: FanoutJob): Promise<FanoutResult> {
    let data = job.data;
    if (!data.message) {
      const claimed = await this.claim(data);
      if ('skipped' in claimed) {
        this.logger.log(`Offer ${data.offerId} (${data.kind}): not announced, ${claimed.skipped}`);
        return claimed;
      }
      data = { ...data, message: claimed, cursor: '', sent: 0 };
      await job.updateData(data);
    }

    const message = data.message!;
    let cursor = data.cursor ?? '';
    let sent = data.sent ?? 0;
    for (;;) {
      const batch = await this.prisma.follow.findMany({
        where: {
          shopId: message.shopId,
          muted: false,
          user: { status: 'active', notifyOffers: true },
          ...(cursor && { userId: { gt: cursor } }),
        },
        orderBy: { userId: 'asc' },
        take: FANOUT_BATCH,
        select: { userId: true },
      });
      if (batch.length === 0) break;

      await this.prisma.notification.createMany({
        data: batch.map((f) => ({
          userId: f.userId,
          type: message.type,
          shopId: message.shopId,
          offerId: data.offerId,
          title: message.title,
          body: message.body,
          link: message.link,
        })),
      });
      await this.notifier.push(
        batch.map((f) => ({ userId: f.userId, ...message, link: message.link })),
      );
      cursor = batch[batch.length - 1]!.userId;
      sent += batch.length;
      await job.updateData({ ...data, cursor, sent });
      if (batch.length < FANOUT_BATCH) break;
    }
    this.logger.log(`Offer ${data.offerId} (${data.kind}): ${sent} followers notified`);
    return { sent };
  }

  /** Step 1: checks and the once-only claim. Returns the message, or why it was skipped. */
  private async claim(data: NotifyFollowersJobData): Promise<FanoutMessage | { skipped: string }> {
    const now = new Date();
    const offer = await this.prisma.offer.findUnique({
      where: { id: data.offerId },
      select: {
        id: true,
        title: true,
        status: true,
        validFrom: true,
        validTo: true,
        discountType: true,
        discountValue: true,
        buyQty: true,
        getQty: true,
        shop: { select: { id: true, slug: true, name: true, status: true, planCode: true } },
        coupon: { select: { id: true, isActive: true, expiresAt: true } },
      },
    });
    if (!offer) return { skipped: 'offer deleted' };
    if (offer.status !== 'active' || offer.validTo <= now) return { skipped: 'offer not live' };
    if (offer.validFrom > now) {
      // The start date moved later after publishing: announce it when it starts.
      await this.notifier.announceOffer(offer.id, data.kind, offer.validFrom);
      return { skipped: 'offer not started; queued for its start' };
    }
    if (offer.shop.status !== 'live') return { skipped: 'shop not live' };

    const plan = await this.prisma.plan.findUnique({
      where: { code: offer.shop.planCode },
      select: { notifyFollowers: true },
    });
    // Paid plans notify followers unless the plan row says otherwise (A-09).
    if (!(plan?.notifyFollowers ?? offer.shop.planCode !== 'free')) {
      return { skipped: 'plan does not notify followers' };
    }

    const couponLive = !!offer.coupon?.isActive && offer.coupon.expiresAt > now;
    if (data.kind === 'offer') {
      const { count } = await this.prisma.offer.updateMany({
        where: { id: offer.id, notifiedAt: null },
        data: { notifiedAt: now },
      });
      if (count === 0) return { skipped: 'already announced' };
      // A coupon that is on at publish is announced with the offer.
      if (couponLive) {
        await this.prisma.coupon.updateMany({
          where: { id: offer.coupon!.id, notifiedAt: null },
          data: { notifiedAt: now },
        });
      }
    } else {
      if (!couponLive) return { skipped: 'coupon not live' };
      const { count } = await this.prisma.coupon.updateMany({
        where: { id: offer.coupon!.id, notifiedAt: null },
        data: { notifiedAt: now },
      });
      if (count === 0) return { skipped: 'coupon already announced' };
    }

    if (!(await this.underDailyCap(offer.shop.id, now))) return { skipped: 'daily cap reached' };

    const label = discountLabel(offer);
    const withCoupon = data.kind === 'coupon' || couponLive;
    return {
      shopId: offer.shop.id,
      type: withCoupon ? 'new_coupon' : 'new_offer',
      title: withCoupon ? `New coupon from ${offer.shop.name}` : `${offer.shop.name}: new offer`,
      body: `${offer.title} · ${label}`,
      link: `/s/${offer.shop.slug}/offers/${offer.id}`,
    };
  }

  /** Counts this announcement against the shop's daily cap (India day). */
  private async underDailyCap(shopId: string, now: Date): Promise<boolean> {
    const { followerNotifyDailyCap } = await this.settings.get();
    const key = `notify:cap:${shopId}:${indiaDate(now)}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 2 * 86_400);
    return count <= followerNotifyDailyCap;
  }
}
