import { Injectable } from '@nestjs/common';
import {
  type Media,
  type ShopMediaKind,
  type shopUploadSchema,
  type UploadTicket,
} from '@adsapp/shared';
import type { z } from 'zod';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { StorageService } from '../../infra/storage/storage.module';
import { INCOMING_PREFIX } from '../media/media-keys';
import { MediaService } from '../media/media.service';

type UploadRequest = z.output<typeof shopUploadSchema>;

/** Uploads per shop per hour (wizard + edits; generous). */
const UPLOAD_LIMIT = { limit: 60, windowSeconds: 3600 };

/** Where a shop's images of one kind live: a saved key proves which shop and field it is for. */
export const shopMediaPrefix = (shopId: string, kind: ShopMediaKind) => `shops/${shopId}/${kind}/`;

/**
 * Shop images: logo, shop-front (signboard) photo, banner and gallery photos,
 * item photos, offer photos and area banners. Keys are
 * `shops/<shopId>/<kind>/<uuid>` (WebP sizes; older images `<uuid>.<ext>`).
 * Upload → confirm → save, see `packages/shared/src/media.ts`.
 */
@Injectable()
export class ShopMediaService {
  constructor(
    private readonly storage: StorageService,
    private readonly rateLimit: RateLimitService,
    private readonly media: MediaService,
  ) {}

  async createUpload(shopId: string, request: UploadRequest): Promise<UploadTicket> {
    await this.rateLimit.consume(
      `upload:shop:${shopId}`,
      UPLOAD_LIMIT.limit,
      UPLOAD_LIMIT.windowSeconds,
      'Too many uploads. Please try again later.',
    );
    return this.media.ticket(
      shopMediaPrefix(shopId, request.kind),
      request.contentType,
      request.size,
    );
  }

  /**
   * Checks and resizes an uploaded image; returns the key to save. The kind
   * comes from the key, and must be one of `kinds` (the catalogue endpoint
   * allows only item and offer photos).
   */
  confirm(shopId: string, kinds: readonly ShopMediaKind[], incomingKey: string): Promise<Media> {
    const kind =
      kinds.find((k) =>
        incomingKey.startsWith(`${INCOMING_PREFIX}${shopMediaPrefix(shopId, k)}`),
      ) ?? kinds[0]!;
    return this.media.confirm(`shop:${shopId}`, incomingKey, shopMediaPrefix(shopId, kind), kind);
  }

  /**
   * Throws MEDIA_INVALID unless every key is a confirmed image of this shop and
   * kind (or one saved before) whose file is there.
   */
  assertKeys(
    shopId: string,
    kind: ShopMediaKind,
    keys: readonly string[],
    field: string,
  ): Promise<void> {
    return this.media.assertImages(shopMediaPrefix(shopId, kind), keys, field);
  }

  url(key: string): Media {
    return this.storage.media(key);
  }
}
