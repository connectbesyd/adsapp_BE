import { Injectable, Logger } from '@nestjs/common';
import { SHOP_LIMITS } from '@adsapp/shared';
import { imageVariantKey } from '../../../infra/storage/media-url';
import { StorageService } from '../../../infra/storage/storage.module';
import { ImageRejected, processImage } from '../image-processor';
import { EXTENSION_TYPES, originalKey } from '../media-keys';
import type { ProcessJobData, ProcessJobResult } from './media-jobs';

/** Variant names never change, so browsers and the CDN may keep them for a year. */
export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';

/**
 * Worker side of confirm: reads the upload from the holding area, writes the
 * public WebP sizes, keeps the original privately and removes the upload.
 * Running it twice is harmless: a second run finds the sizes already there.
 */
@Injectable()
export class MediaProcessService {
  private readonly logger = new Logger(MediaProcessService.name);

  constructor(private readonly storage: StorageService) {}

  async run(data: ProcessJobData): Promise<ProcessJobResult> {
    const size = await this.storage.size(data.incomingKey);
    if (size === null) {
      if (await this.storage.exists(imageVariantKey(data.key, 'md')))
        return { ok: true, width: 0, height: 0 };
      return {
        ok: false,
        reason: 'missing',
        message: "This photo didn't upload. Please upload it again.",
      };
    }
    if (size > SHOP_LIMITS.MAX_UPLOAD_BYTES) {
      await this.storage.delete(data.incomingKey);
      return {
        ok: false,
        reason: 'too_large',
        message: 'This photo is over 10 MB. Please use a smaller one.',
      };
    }

    const input = await this.storage.getObject(data.incomingKey);
    let image;
    try {
      image = await processImage(input, data.profile);
    } catch (error) {
      if (!(error instanceof ImageRejected)) throw error;
      this.logger.log(`Refused ${data.incomingKey}: ${error.reason}`);
      await this.storage.delete(data.incomingKey);
      return { ok: false, reason: error.reason, message: error.message };
    }

    await this.save(data.key, image.variants);
    await this.storage.putObject(originalKey(data.key, data.ext), input, {
      contentType: EXTENSION_TYPES[data.ext],
      public: false,
    });
    await this.storage.delete(data.incomingKey);
    return { ok: true, width: image.width, height: image.height };
  }

  /** Writes the WebP sizes of an image folder (also used by the backfill script). */
  async save(key: string, variants: { size: 'sm' | 'md' | 'lg'; data: Buffer }[]): Promise<void> {
    for (const v of variants) {
      await this.storage.putObject(imageVariantKey(key, v.size), v.data, {
        contentType: 'image/webp',
        public: true,
        cacheControl: IMMUTABLE_CACHE,
      });
    }
  }
}
