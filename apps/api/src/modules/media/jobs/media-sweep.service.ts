import { Injectable, Logger } from '@nestjs/common';
import { MEDIA_LIMITS } from '@adsapp/shared';
import { AlertService } from '../../../infra/alerts/alerts.module';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { StorageService } from '../../../infra/storage/storage.module';
import {
  INCOMING_PREFIX,
  ORIGINALS_PREFIX,
  ownerKeyOf,
  PUBLIC_IMAGE_PREFIXES,
} from '../media-keys';
import { usedImageKeys } from './media-columns';

export interface SweepResult {
  scanned: number;
  deleted: number;
  /** True when the sweep stopped because it would have deleted too much. */
  aborted: boolean;
}

/** Above this share of files, a sweep is assumed broken (e.g. a missing column) and stops. */
const MAX_SHARE = 0.5;
const MIN_FILES_FOR_SHARE_CHECK = 200;

/**
 * Daily: deletes image files no row points to (replaced or removed images,
 * photos uploaded but never saved, deleted shops and accounts), their kept
 * originals, and uploads never confirmed. Files younger than
 * `MEDIA_LIMITS.UNUSED_GRACE_HOURS` are kept, since a form may still be saved.
 * Other private files (creator screenshots) are never looked at.
 */
@Injectable()
export class MediaSweepService {
  private readonly logger = new Logger(MediaSweepService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly alerts: AlertService,
  ) {}

  async sweep(now = new Date()): Promise<SweepResult> {
    const cutoff = now.getTime() - MEDIA_LIMITS.UNUSED_GRACE_HOURS * 3_600_000;
    const used = await usedImageKeys(this.prisma);
    const unused: string[] = [];
    let scanned = 0;

    for (const prefix of [...PUBLIC_IMAGE_PREFIXES, ORIGINALS_PREFIX, INCOMING_PREFIX]) {
      for await (const page of this.storage.list(prefix)) {
        for (const file of page) {
          scanned += 1;
          if (file.lastModified.getTime() > cutoff) continue;
          if (prefix === INCOMING_PREFIX) {
            unused.push(file.key);
            continue;
          }
          const owner = ownerKeyOf(file.key);
          if (owner && !used.has(owner)) unused.push(file.key);
        }
      }
    }

    if (scanned >= MIN_FILES_FOR_SHARE_CHECK && unused.length > scanned * MAX_SHARE) {
      const message = `Media sweep stopped: it would delete ${unused.length} of ${scanned} files. Check usedImageKeys().`;
      this.logger.error(message);
      await this.alerts.send(message);
      return { scanned, deleted: 0, aborted: true };
    }

    let deleted = 0;
    for (const key of unused) {
      try {
        await this.storage.delete(key);
        deleted += 1;
      } catch (error) {
        this.logger.warn(`Could not delete ${key}: ${(error as Error).message}`);
      }
    }
    this.logger.log(`Media sweep: ${deleted} of ${scanned} files deleted`);
    return { scanned, deleted, aborted: false };
  }
}
