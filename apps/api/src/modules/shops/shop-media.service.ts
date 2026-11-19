import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type ShopMediaKind,
  type shopUploadSchema,
  type UploadTicket,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { StorageService } from '../../infra/storage/storage.module';

type UploadRequest = z.output<typeof shopUploadSchema>;

const EXTENSIONS: Record<UploadRequest['contentType'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Uploads per shop per hour (wizard + edits; generous). */
const UPLOAD_LIMIT = { limit: 60, windowSeconds: 3600 };

/**
 * Shop images: logo, shop-front (signboard) photo, banner and gallery photos.
 * Keys are `shops/<shopId>/<kind>/<uuid>.<ext>`, so a saved key proves which
 * shop and field it was issued for.
 */
@Injectable()
export class ShopMediaService {
  constructor(
    private readonly storage: StorageService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async createUpload(shopId: string, request: UploadRequest): Promise<UploadTicket> {
    await this.rateLimit.consume(
      `upload:shop:${shopId}`,
      UPLOAD_LIMIT.limit,
      UPLOAD_LIMIT.windowSeconds,
      'Too many uploads. Please try again later.',
    );
    const key = `shops/${shopId}/${request.kind}/${randomUUID()}.${EXTENSIONS[request.contentType]}`;
    const put = await this.storage.presignPut(key, request.contentType, request.size);
    return { key, ...put };
  }

  /** Throws MEDIA_INVALID unless the key was issued for this shop and kind of image. */
  assertKey(shopId: string, kind: ShopMediaKind, key: string, field: string): void {
    if (!isShopMediaKey(shopId, kind, key)) {
      throw new AppError(
        ErrorCode.MEDIA_INVALID,
        'This image was not uploaded for this field. Please upload it again.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { field },
      );
    }
  }

  url(key: string): string {
    return this.storage.publicUrl(key);
  }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export function isShopMediaKey(shopId: string, kind: ShopMediaKind, key: string): boolean {
  return new RegExp(`^shops/${shopId}/${kind}/${UUID}\\.(?:jpg|png|webp)$`).test(key);
}
