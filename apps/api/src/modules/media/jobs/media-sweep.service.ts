import { Injectable, Logger } from '@nestjs/common';
import { MEDIA_LIMITS } from '@adsapp/shared';
import { AlertService } from '../../../infra/alerts/alerts.module';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { StorageService, type StoredObject } from '../../../infra/storage/storage.module';
import { INCOMING_PREFIX, ORIGINALS_PREFIX, ownerKeyOf } from '../media-keys';
import { IMAGE_SCOPES, type ImageScope, usedImageKeys } from './media-columns';

export interface SweepResult {
  scanned: number;
  deleted: number;
  /** True when the sweep stopped because it would have deleted too much. */
  aborted: boolean;
}

/** Above this share of files, a sweep is assumed broken (e.g. a missing column) and stops. */
const MAX_SHARE = 0.5;
const MIN_FILES_FOR_SHARE_CHECK = 200;
/** Owners (shops, posters, reporters) whose rows are read in one go. */
const OWNERS_PER_QUERY = 200;
/** S3 DeleteObjects takes at most 1,000 keys. */
const DELETE_BATCH = 1000;

/** `shops/<id>/logo/<uuid>/md.webp` → scope `shops`, owner `<id>`; originals too. */
export function ownerOf(objectKey: string): { scope: ImageScope; owner: string } | null {
  const key = objectKey.startsWith(ORIGINALS_PREFIX)
    ? objectKey.slice(ORIGINALS_PREFIX.length)
    : objectKey;
  const [scope, owner] = key.split('/', 2);
  if (!owner || !(IMAGE_SCOPES as readonly string[]).includes(scope!)) return null;
  return { scope: scope as ImageScope, owner };
}

interface Group {
  scope: ImageScope;
  owner: string;
  files: StoredObject[];
}

interface Totals extends SweepResult {
  unused: number;
}

/**
 * Deletes image files no row points to (replaced or removed images, photos
 * uploaded but never saved, deleted shops and accounts) and their kept
 * originals. Files younger than `MEDIA_LIMITS.UNUSED_GRACE_HOURS` are kept,
 * since a form may still be saved. Other private files (creator screenshots)
 * are never looked at.
 *
 * Built for India scale (audit LIM-10): files are listed a page at a time and
 * checked a few hundred owners at a time (`usedImageKeys` reads only their
 * rows), and deleted 1,000 per request. Two ways in:
 * - `sweepOwner(folder)`: one shop's (or poster's) folder, queued an hour
 *   after its images are saved (`MediaService.assertImages`), so a replaced
 *   photo's files go the same day;
 * - `sweep()`: weekly, everything, for what the first can't see (deleted
 *   shops and accounts, removed rows). Uploads never confirmed
 *   (`private/incoming/`) expire by the bucket's lifecycle rule
 *   (`pnpm --filter api media:lifecycle`); the weekly sweep also deletes any left.
 * Both stop and alert instead of deleting more than half of what they scanned.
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
    const totals: Totals = { scanned: 0, deleted: 0, aborted: false, unused: 0 };
    const cutoff = this.cutoff(now);
    const roots = [
      ...IMAGE_SCOPES.map((s) => `${s}/`),
      ...IMAGE_SCOPES.map((s) => `${ORIGINALS_PREFIX}${s}/`),
    ];
    for (const root of roots) {
      await this.sweepRoot(root, cutoff, totals);
      if (totals.aborted) return this.result(totals);
    }
    // Normally empty: the lifecycle rule expires these after a day.
    for await (const page of this.storage.list(INCOMING_PREFIX)) {
      totals.scanned += page.length;
      const old = page.filter((f) => f.lastModified.getTime() <= cutoff).map((f) => f.key);
      totals.deleted += await this.deleteKeys(old);
    }
    this.logger.log(`Media sweep: ${totals.deleted} of ${totals.scanned} files deleted`);
    return this.result(totals);
  }

  /** One owner's folder, e.g. `shops/<shopId>/` (and its originals). */
  async sweepOwner(folder: string, now = new Date()): Promise<SweepResult> {
    const owner = ownerOf(folder);
    if (!owner || folder !== `${owner.scope}/${owner.owner}/`) {
      throw new Error(`Not an image owner folder: ${folder}`);
    }
    const totals: Totals = { scanned: 0, deleted: 0, aborted: false, unused: 0 };
    const cutoff = this.cutoff(now);
    const files: StoredObject[] = [];
    for (const prefix of [folder, `${ORIGINALS_PREFIX}${folder}`]) {
      for await (const page of this.storage.list(prefix)) files.push(...page);
    }
    // One owner's unused share can be high (a shop that changed every photo),
    // so no share check here; the weekly sweep has it.
    await this.checkGroups([{ ...owner, files }], cutoff, totals, false);
    if (totals.deleted > 0) this.logger.log(`Media sweep of ${folder}: ${totals.deleted} deleted`);
    return this.result(totals);
  }

  /** Lists one root a page at a time; files of one owner come together (sorted keys). */
  private async sweepRoot(root: string, cutoff: number, totals: Totals): Promise<void> {
    let pending: Group[] = [];
    let current: Group | null = null;
    const flush = async () => {
      await this.checkGroups(pending, cutoff, totals, true);
      pending = [];
    };
    for await (const page of this.storage.list(root)) {
      for (const file of page) {
        const owner = ownerOf(file.key);
        if (!owner) continue;
        if (!current || current.owner !== owner.owner || current.scope !== owner.scope) {
          current = { ...owner, files: [] };
          pending.push(current);
          if (pending.length > OWNERS_PER_QUERY) {
            const last = pending.pop()!;
            await flush();
            if (totals.aborted) return;
            pending.push(last);
          }
        }
        current.files.push(file);
      }
    }
    await flush();
  }

  /** Finds the unused old files of these owners (one scope) and deletes them. */
  private async checkGroups(
    groups: Group[],
    cutoff: number,
    totals: Totals,
    shareCheck: boolean,
  ): Promise<void> {
    if (groups.length === 0 || totals.aborted) return;
    const scope = groups[0]!.scope;
    const used = await usedImageKeys(
      this.prisma,
      scope,
      groups.map((g) => g.owner),
    );
    const unused: string[] = [];
    for (const g of groups) {
      totals.scanned += g.files.length;
      for (const file of g.files) {
        if (file.lastModified.getTime() > cutoff) continue;
        const key = ownerKeyOf(file.key);
        if (key && !used.has(key)) unused.push(file.key);
      }
    }
    totals.unused += unused.length;
    if (
      shareCheck &&
      totals.scanned >= MIN_FILES_FOR_SHARE_CHECK &&
      totals.unused > totals.scanned * MAX_SHARE
    ) {
      const message = `Media sweep stopped: it would delete ${totals.unused} of ${totals.scanned} files. Check usedImageKeys().`;
      this.logger.error(message);
      await this.alerts.send(message);
      totals.aborted = true;
      return;
    }
    totals.deleted += await this.deleteKeys(unused);
  }

  /** Deletes 1,000 at a time; one by one if the store refuses batch deletes. */
  private async deleteKeys(keys: string[]): Promise<number> {
    let deleted = 0;
    for (let i = 0; i < keys.length; i += DELETE_BATCH) {
      const batch = keys.slice(i, i + DELETE_BATCH);
      try {
        const failed = await this.storage.deleteMany(batch);
        deleted += batch.length - failed.length;
        if (failed.length > 0) this.logger.warn(`Could not delete ${failed.length} files`);
      } catch (error) {
        this.logger.warn(`Batch delete failed (${(error as Error).message}); deleting one by one`);
        for (const key of batch) {
          try {
            await this.storage.delete(key);
            deleted += 1;
          } catch (e) {
            this.logger.warn(`Could not delete ${key}: ${(e as Error).message}`);
          }
        }
      }
    }
    return deleted;
  }

  private cutoff(now: Date): number {
    return now.getTime() - MEDIA_LIMITS.UNUSED_GRACE_HOURS * 3_600_000;
  }

  private result(t: Totals): SweepResult {
    return { scanned: t.scanned, deleted: t.deleted, aborted: t.aborted };
  }
}
