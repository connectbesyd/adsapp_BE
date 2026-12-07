import { randomUUID } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type CreatorApplication,
  type creatorApplicationInputSchema,
  type creatorUploadSchema,
  ErrorCode,
  type MyCreator,
  type UploadTicket,
  youtubeHandle,
} from '@adsapp/shared';
import type { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { SettingsService } from '../../common/settings/settings.service';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { StorageService } from '../../infra/storage/storage.module';
import { assertKnownPincode, placeRefs } from '../places/places.service';
import { type ApplicationRow, toApplication } from './creator.mapper';

type Apply = z.output<typeof creatorApplicationInputSchema>;
type Upload = z.output<typeof creatorUploadSchema>;

const DAY = 86_400_000;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;

export const screenshotPrefix = (userId: string) => `private/creator-applications/${userId}/`;

const fail = (code: ErrorCode, message: string, status = HttpStatus.CONFLICT, details?: object) =>
  new AppError(code, message, status, details as Record<string, unknown> | undefined);

/**
 * Becoming a creator (CR-01, CR-02 without a verification code). Logged-in
 * end users only (not owners, staff or admins), while the programme is on.
 * One waiting application at a time; after a rejection, wait
 * `creatorReapplyDays`; blocked users can't apply; a channel belongs to one
 * creator. The YouTube Studio screenshots are private files that only
 * managers open through short-lived signed links.
 */
@Injectable()
export class CreatorApplicationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly storage: StorageService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async status(userId: string, now = new Date()): Promise<MyCreator> {
    const s = await this.settings.get();
    const [profile, latest] = await Promise.all([
      this.prisma.creatorProfile.findUnique({
        where: { userId },
        select: { status: true },
      }),
      this.prisma.creatorApplication.findFirst({
        where: { userId },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const application = latest ? await this.view(latest) : null;
    const reapplyAt =
      latest?.status === 'rejected' && latest.reviewedAt
        ? new Date(latest.reviewedAt.getTime() + s.creatorReapplyDays * DAY)
        : null;
    let state: MyCreator['state'] = 'none';
    if (profile?.status === 'active') state = 'approved';
    else if (profile?.status === 'blocked') state = 'blocked';
    else if (latest?.status === 'pending') state = 'pending';
    else if (profile?.status === 'revoked') state = 'revoked';
    else if (latest?.status === 'rejected') state = 'rejected';
    return {
      enabled: s.creatorsEnabled,
      state,
      minSubscribers: s.creatorMinSubscribers,
      application,
      reapplyAt: reapplyAt && reapplyAt > now ? reapplyAt.toISOString() : null,
    };
  }

  /** A private pre-signed PUT for one screenshot. */
  async upload(userId: string, input: Upload): Promise<UploadTicket> {
    await this.assertMayApply(userId);
    await this.rateLimit.consume(`creator-upload:${userId}`, 20, 86_400);
    const key = `${screenshotPrefix(userId)}${randomUUID()}.${EXT[input.contentType]}`;
    const put = await this.storage.presignPutPrivate(key, input.contentType, input.size);
    return { key, ...put };
  }

  async apply(userId: string, input: Apply, now = new Date()): Promise<MyCreator> {
    const s = await this.assertMayApply(userId);
    if (input.subscribers < s.creatorMinSubscribers) {
      throw fail(
        ErrorCode.CREATOR_MIN_SUBSCRIBERS,
        `Creators need at least ${s.creatorMinSubscribers.toLocaleString('en-IN')} YouTube subscribers.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { minimum: s.creatorMinSubscribers, field: 'subscribers' },
      );
    }
    const handle = youtubeHandle(input.channelUrl)!;
    const taken = await this.prisma.creatorProfile.findUnique({
      where: { channelHandle: handle },
      select: { userId: true },
    });
    if (taken && taken.userId !== userId) {
      throw fail(
        ErrorCode.CHANNEL_ALREADY_CREATOR,
        'This channel already belongs to a creator on Adsapp. Contact support if it is yours.',
        HttpStatus.CONFLICT,
        { field: 'channelUrl' },
      );
    }
    const last = await this.prisma.creatorApplication.findFirst({
      where: { userId, status: 'rejected' },
      orderBy: { reviewedAt: 'desc' },
      select: { reviewedAt: true },
    });
    const reapplyAt =
      last?.reviewedAt && new Date(last.reviewedAt.getTime() + s.creatorReapplyDays * DAY);
    if (reapplyAt && reapplyAt > now) {
      throw fail(
        ErrorCode.CREATOR_REAPPLY_WAIT,
        `You can apply again on ${reapplyAt.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })}.`,
        HttpStatus.CONFLICT,
        { reapplyAt: reapplyAt.toISOString() },
      );
    }
    await this.assertPlaces(input.homePincode, input.categoryIds);
    await this.assertScreenshots(userId, input.screenshots);
    await this.prisma.creatorApplication
      .create({
        data: {
          userId,
          channelHandle: handle,
          channelUrl: `https://www.youtube.com/${handle}`,
          subscribers: input.subscribers,
          screenshots: input.screenshots,
          homePincode: input.homePincode,
          categoryIds: input.categoryIds,
          bio: input.bio,
        },
      })
      .catch((error: unknown) => {
        // Partial unique index: one pending application per user.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          throw pendingExists();
        }
        throw error;
      });
    return this.status(userId, now);
  }

  /** Withdraws the waiting application. */
  async withdraw(userId: string): Promise<MyCreator> {
    const { count } = await this.prisma.creatorApplication.updateMany({
      where: { userId, status: 'pending' },
      data: { status: 'withdrawn', reviewedAt: new Date() },
    });
    if (count === 0) {
      throw new AppError(ErrorCode.NOT_FOUND, 'No waiting application.', HttpStatus.NOT_FOUND);
    }
    return this.status(userId);
  }

  /** Programme on, an end user, not blocked, not a creator already, nothing waiting. */
  private async assertMayApply(userId: string) {
    const s = await this.settings.get();
    if (!s.creatorsEnabled) {
      throw fail(
        ErrorCode.FORBIDDEN,
        'The creator programme is not open yet.',
        HttpStatus.FORBIDDEN,
      );
    }
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        role: true,
        creatorProfile: { select: { status: true } },
        creatorApplications: { where: { status: 'pending' }, select: { id: true } },
      },
    });
    if (user.role !== 'user') {
      throw fail(
        ErrorCode.FORBIDDEN,
        'Shop accounts can’t apply. Post shop videos from your dashboard instead.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (user.creatorProfile?.status === 'blocked') {
      throw fail(
        ErrorCode.CREATOR_BLOCKED,
        'Adsapp stopped this account from the creator programme.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (user.creatorProfile?.status === 'active') {
      throw fail(ErrorCode.CREATOR_APPLICATION_EXISTS, 'You are already an Adsapp creator.');
    }
    if (user.creatorApplications.length > 0) throw pendingExists();
    return s;
  }

  private async assertPlaces(homePincode: string, categoryIds: string[]): Promise<void> {
    await assertKnownPincode(this.prisma, homePincode, 'homePincode');
    const categories = await this.prisma.category.count({ where: { id: { in: categoryIds } } });
    if (categories !== categoryIds.length) {
      throw fail(
        ErrorCode.VALIDATION_FAILED,
        'Pick your categories from the list.',
        HttpStatus.BAD_REQUEST,
        { issues: [{ path: 'categoryIds', message: 'Not found' }] },
      );
    }
  }

  /** Each key is one of the user's own private uploads, and was uploaded. */
  private async assertScreenshots(userId: string, keys: string[]): Promise<void> {
    const prefix = screenshotPrefix(userId);
    const ok = await Promise.all(
      keys.map(async (k) => k.startsWith(prefix) && !k.includes('..') && this.storage.exists(k)),
    );
    if (ok.includes(false)) {
      throw fail(
        ErrorCode.MEDIA_INVALID,
        'Upload your screenshots again.',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { field: 'screenshots' },
      );
    }
  }

  private async view(row: ApplicationRow): Promise<CreatorApplication> {
    const [categories, homes] = await Promise.all([
      this.prisma.category.findMany({
        where: { id: { in: row.categoryIds } },
        select: { id: true, name: true },
      }),
      placeRefs(this.prisma, [row.homePincode]),
    ]);
    return toApplication(row, categories, homes);
  }
}

function pendingExists(): AppError {
  return fail(
    ErrorCode.CREATOR_APPLICATION_EXISTS,
    'Your application is waiting for a decision. You can withdraw it and apply again.',
  );
}
