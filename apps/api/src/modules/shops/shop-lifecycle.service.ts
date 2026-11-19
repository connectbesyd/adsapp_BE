import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode, QueueName, type ShopStatusCard } from '@adsapp/shared';
import type { Queue } from 'bullmq';
import { AppError } from '../../common/errors/app-error';
import { type Env } from '../../config/env.schema';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { type GoLiveJobData, goLiveJobId, ShopJob } from './jobs/shop-jobs';
import { shopSuspended } from './shop-errors';
import { missingForPublish, statusCard, type ShopStatusFields } from './shop-status';

const statusSelect = {
  status: true,
  statusReason: true,
  wizardStep: true,
  name: true,
  categoryId: true,
  areaId: true,
  addressLine: true,
  signboardPhoto: true,
  timings: true,
  whatsapp: true,
  publishedAt: true,
  wentLiveAt: true,
} as const;

/**
 * Shop status (S-03) and "Publish my shop" (rule 3): setting_up → going_live,
 * then the worker's `shop.go-live` job sets `live` after
 * SHOP_GO_LIVE_DELAY_MINUTES with no admin confirmation. Pause, suspend and
 * restore are admin actions (A-04, A-11).
 */
@Injectable()
export class ShopLifecycleService {
  private readonly goLiveDelayMinutes: number;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QueueName.SHOPS) private readonly queue: Queue<GoLiveJobData>,
    config: ConfigService<Env, true>,
  ) {
    this.goLiveDelayMinutes = config.get('SHOP_GO_LIVE_DELAY_MINUTES', { infer: true });
  }

  async statusCard(shopId: string): Promise<ShopStatusCard> {
    return statusCard(await this.load(shopId), this.goLiveDelayMinutes);
  }

  /**
   * Starts the go-live wait. Only from `setting_up`, only with every required
   * wizard field filled (else SHOP_INCOMPLETE with the missing fields).
   */
  async publish(shopId: string): Promise<ShopStatusCard> {
    const shop = await this.load(shopId);
    if (shop.status === 'suspended') throw shopSuspended();
    if (shop.status !== 'setting_up') throw alreadyPublished(shop.status);
    const missing = missingForPublish(shop);
    if (missing.length > 0) {
      throw new AppError(
        ErrorCode.SHOP_INCOMPLETE,
        'Finish the shop details before publishing.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { missing },
      );
    }

    const now = new Date();
    // Conditional update: a second tap (or a parallel request) can't publish twice.
    const { count } = await this.prisma.shop.updateMany({
      where: { id: shopId, status: 'setting_up' },
      data: { status: 'going_live', publishedAt: now, termsAcceptedAt: now },
    });
    if (count === 0) throw alreadyPublished('going_live');

    try {
      await this.queue.add(
        ShopJob.GO_LIVE,
        { shopId },
        {
          delay: this.goLiveDelayMinutes * 60_000,
          jobId: goLiveJobId(shopId),
          removeOnComplete: true,
        },
      );
    } catch (error) {
      // Without the job the shop would wait forever: undo so the owner can retry.
      await this.prisma.shop.updateMany({
        where: { id: shopId, status: 'going_live' },
        data: { status: 'setting_up', publishedAt: null, termsAcceptedAt: null },
      });
      throw error;
    }

    return statusCard({ ...shop, status: 'going_live', publishedAt: now }, this.goLiveDelayMinutes);
  }

  private load(shopId: string): Promise<ShopStatusFields> {
    return this.prisma.shop.findUniqueOrThrow({ where: { id: shopId }, select: statusSelect });
  }
}

const alreadyPublished = (status: string) =>
  new AppError(
    ErrorCode.SHOP_ALREADY_PUBLISHED,
    'This shop is already published.',
    HttpStatus.CONFLICT,
    { status },
  );
