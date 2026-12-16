import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ErrorCode,
  type Media,
  MEDIA_LIMITS,
  type MediaProfile,
  QueueName,
  type UploadTicket,
} from '@adsapp/shared';
import { type Queue, QueueEvents } from 'bullmq';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { type Env } from '../../config/env.schema';
import { createRedisClient } from '../../infra/redis/redis.factory';
import { imageVariantKey } from '../../infra/storage/media-url';
import { StorageService } from '../../infra/storage/storage.module';
import {
  MediaJob,
  type ProcessJobData,
  type ProcessJobResult,
  SWEEP_OWNER_DELAY_MS,
  type SweepOwnerJobData,
} from './jobs/media-jobs';
import {
  IMAGE_EXTENSIONS,
  incomingKey,
  isImageKey,
  newImageKey,
  parseIncomingKey,
} from './media-keys';

type ImageContentType = keyof typeof IMAGE_EXTENSIONS;

/**
 * Uploaded photos, API side (see `packages/shared/src/media.ts`): issue a
 * private upload, confirm it (the worker checks and resizes it while the
 * request waits), and check saved keys. Every module that takes photos calls
 * these with its own key prefix, e.g. `shops/<shopId>/logo/`.
 */
@Injectable()
export class MediaService implements OnModuleDestroy {
  private readonly logger = new Logger(MediaService.name);
  private events?: Promise<QueueEvents>;

  constructor(
    private readonly storage: StorageService,
    private readonly rateLimit: RateLimitService,
    private readonly config: ConfigService<Env, true>,
    @InjectQueue(QueueName.MEDIA) private readonly queue: Queue,
    @InjectQueue(QueueName.MAINTENANCE) private readonly maintenance: Queue,
  ) {}

  /** A pre-signed PUT to the private holding area; send the returned key to confirm. */
  async ticket(prefix: string, contentType: ImageContentType, size: number): Promise<UploadTicket> {
    const key = incomingKey(newImageKey(prefix), IMAGE_EXTENSIONS[contentType]);
    return { key, ...(await this.storage.presignPutPrivate(key, contentType, size)) };
  }

  /**
   * Checks and resizes an uploaded file and returns the image to save.
   * `owner` scopes the rate limit (a shop or user id). MEDIA_INVALID when the
   * key wasn't issued under `prefix`, the file is missing, or it isn't a
   * usable picture; MEDIA_NOT_READY when the worker doesn't answer in time.
   */
  async confirm(
    owner: string,
    incoming: string,
    prefix: string,
    profile: MediaProfile,
  ): Promise<Media> {
    await this.rateLimit.consume(
      `media-confirm:${owner}`,
      MEDIA_LIMITS.CONFIRMS_PER_HOUR,
      3600,
      'Too many photos. Please try again later.',
    );
    const parsed = parseIncomingKey(incoming, prefix);
    if (!parsed)
      throw invalid('key', 'missing', 'This photo was not uploaded here. Please upload it again.');

    const events = await this.queueEvents();
    const data: ProcessJobData = {
      incomingKey: incoming,
      key: parsed.key,
      ext: parsed.ext,
      profile,
    };
    // One try: the owner is waiting, and a refused picture won't get better.
    const job = await this.queue.add(MediaJob.PROCESS, data, {
      attempts: 1,
      removeOnComplete: { age: 3600 },
      removeOnFail: { age: 24 * 3600 },
    });
    let result: ProcessJobResult;
    try {
      result = (await job.waitUntilFinished(
        events,
        MEDIA_LIMITS.CONFIRM_TIMEOUT_MS,
      )) as ProcessJobResult;
    } catch (error) {
      this.logger.warn(`media.process ${job.id} for ${parsed.key}: ${(error as Error).message}`);
      throw new AppError(
        ErrorCode.MEDIA_NOT_READY,
        "We couldn't prepare this photo right now. Please try again.",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!result.ok) throw invalid('key', result.reason, result.message);
    return this.storage.media(parsed.key);
  }

  /**
   * Throws MEDIA_INVALID unless every key is an image issued under `prefix`
   * whose WebP sizes are there.
   */
  async assertImages(prefix: string, keys: readonly string[], field: string): Promise<void> {
    if (keys.some((key) => !isImageKey(key, prefix))) {
      throw invalid(
        field,
        undefined,
        'This image was not uploaded for this field. Please upload it again.',
      );
    }
    const found = await Promise.all(
      [...new Set(keys)].map((key) =>
        this.storage.exists(imageVariantKey(key, 'md')),
      ),
    );
    if (found.includes(false)) {
      throw invalid(
        field,
        'missing',
        "This image didn't finish uploading. Please upload it again.",
      );
    }
    this.sweepLater(prefix);
  }

  /**
   * Images of this owner are being saved, so older ones may have just been
   * replaced: an hour from now, delete the owner's files no row points to
   * (audit LIM-10; `MediaSweepService.sweepOwner`). At most one waits per
   * owner. Best effort: the weekly sweep catches anything missed.
   */
  private sweepLater(prefix: string): void {
    const [scope, owner] = prefix.split('/', 2);
    if (!scope || !owner) return;
    const folder = `${scope}/${owner}/`;
    const data: SweepOwnerJobData = { folder };
    const failed = (error: unknown) =>
      this.logger.warn(`Could not queue the sweep of ${folder}: ${(error as Error).message}`);
    try {
      void this.maintenance
        .add(MediaJob.SWEEP_OWNER, data, {
          // One waiting job per folder (BullMQ ids can't contain ':').
          jobId: `sweep-owner__${scope}__${owner}`,
          delay: SWEEP_OWNER_DELAY_MS,
          attempts: 2,
          removeOnComplete: true,
          removeOnFail: { count: 100 },
        })
        .catch(failed);
    } catch (error) {
      failed(error);
    }
  }

  private queueEvents(): Promise<QueueEvents> {
    this.events ??= (async () => {
      const events = new QueueEvents(QueueName.MEDIA, {
        connection: createRedisClient(this.config.get('REDIS_URL', { infer: true }), {
          maxRetriesPerRequest: null,
        }),
        prefix: 'adsapp:bull',
      });
      await events.waitUntilReady();
      return events;
    })();
    return this.events;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.events) await (await this.events).close();
  }
}

function invalid(field: string, reason: string | undefined, message: string): AppError {
  return new AppError(ErrorCode.MEDIA_INVALID, message, HttpStatus.UNPROCESSABLE_ENTITY, {
    field,
    ...(reason ? { reason } : {}),
  });
}
