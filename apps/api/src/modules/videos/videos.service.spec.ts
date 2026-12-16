import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import { CreatorApplicationsService } from '../creators/creator-applications.service';
import type { ShopVideosService } from './shop-videos.service';
import { VideosService } from './videos.service';
import type { YoutubeClient } from './youtube.client';

const failure = (p: Promise<unknown>) => p.then(() => null).catch((e: AppError) => e.code);

describe('VideosService.create (U-25, CR-05)', () => {
  let settings: Record<string, unknown>;
  let user: { canPostVideos: boolean };
  let profile: Record<string, unknown> | null;
  let yt: Record<string, unknown>;
  const db = {
    user: { findUniqueOrThrow: jest.fn(() => Promise.resolve(user)) },
    creatorProfile: { findUnique: jest.fn(() => Promise.resolve(profile)) },
    creatorVideo: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'v1' }),
    },
    shop: {
      findFirst: jest.fn().mockResolvedValue({ id: 's1' }),
      findUnique: jest.fn().mockResolvedValue({ ownerId: 'owner1' }),
    },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([
      {
        id: 'v1',
        external_id: 'dQw4w9WgXcQ',
        title: 'T',
        thumbnail_url: null,
        channel_name: 'Adhi',
        caption: null,
        place_name: 'Kakkanad',
        lat: 10,
        lng: 76,
        distance_m: 0,
        created_at: new Date(),
        by_shop: false,
        paid_partnership: true,
        status: 'live',
        status_reason: null,
        hidden_by_owner: false,
        user_id: 'u1',
        creator_id: 'u1',
        creator_name: 'Adhi',
        creator_handle: '@adhi',
        creator_points: 0,
        shop_id: null,
        shop_slug: null,
        shop_name: null,
      },
    ]),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const youtube = {
    idOf: jest.fn().mockReturnValue('dQw4w9WgXcQ'),
    fetch: jest.fn(() => Promise.resolve(yt)),
  };
  const shopVideos = { create: jest.fn().mockResolvedValue({ id: 'shop-video' }) };
  const service = new VideosService(
    prisma as unknown as PrismaService,
    youtube as unknown as YoutubeClient,
    { get: jest.fn(() => Promise.resolve(settings)) } as unknown as SettingsService,
    { consume: jest.fn() } as unknown as RateLimitService,
    shopVideos as unknown as ShopVideosService,
  );
  const input = {
    url: 'https://youtube.com/shorts/dQw4w9WgXcQ',
    location: { lat: 10, lng: 76 },
    placeName: 'Kakkanad',
    paidPartnership: true,
  };
  const viewer = { id: 'u1', role: 'user' as const };

  beforeEach(() => {
    jest.clearAllMocks();
    settings = { creatorsEnabled: true };
    user = { canPostVideos: true };
    profile = { userId: 'u1', status: 'active', channelHandle: '@adhi' };
    yt = {
      id: 'dQw4w9WgXcQ',
      title: 'T',
      thumbnailUrl: null,
      channelName: 'Adhi',
      channelHandle: '@adhi',
    };
  });

  it('an approved creator posts a reel from their channel, with the Paid partnership tick', async () => {
    await expect(service.create(viewer, input)).resolves.toBeDefined();
    expect(db.creatorVideo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          creatorId: 'u1',
          channelHandle: '@adhi',
          paidPartnership: true,
        }) as unknown,
      }),
    );
  });

  it('with the programme on, only creators post (CREATOR_REQUIRED)', async () => {
    profile = null;
    await expect(failure(service.create(viewer, input))).resolves.toBe(ErrorCode.CREATOR_REQUIRED);
    profile = { userId: 'u1', status: 'revoked', channelHandle: '@adhi' };
    await expect(failure(service.create(viewer, input))).resolves.toBe(ErrorCode.CREATOR_REQUIRED);
  });

  it('before the programme anyone may post, as a plain video', async () => {
    settings = { creatorsEnabled: false };
    profile = null;
    await service.create(viewer, input);
    expect(db.creatorVideo.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ creatorId: null }) as unknown }),
    );
  });

  it('another channel’s video is refused (VIDEO_NOT_FROM_CHANNEL)', async () => {
    yt = { ...yt, channelHandle: '@someoneelse' };
    await expect(failure(service.create(viewer, input))).resolves.toBe(
      ErrorCode.VIDEO_NOT_FROM_CHANNEL,
    );
  });

  it('a blocked poster can’t post; a posted video can’t be posted again', async () => {
    user = { canPostVideos: false };
    await expect(failure(service.create(viewer, input))).resolves.toBe(
      ErrorCode.VIDEO_POSTING_BLOCKED,
    );
    user = { canPostVideos: true };
    db.creatorVideo.findUnique.mockResolvedValueOnce({ id: 'old' });
    await expect(failure(service.create(viewer, input))).resolves.toBe(
      ErrorCode.VIDEO_ALREADY_POSTED,
    );
  });

  it('an owner tagging their own shop makes a shop video (plan limit, shop pin)', async () => {
    settings = { creatorsEnabled: false };
    await service.create({ id: 'owner1', role: 'owner' }, { ...input, shopId: 's1' });
    expect(shopVideos.create).toHaveBeenCalledWith('s1', 'owner1', {
      url: input.url,
      caption: null,
    });
    expect(db.creatorVideo.create).not.toHaveBeenCalled();
  });
});

describe('CreatorApplicationsService.apply (CR-01)', () => {
  let settings: Record<string, unknown>;
  let user: Record<string, unknown>;
  let taken: { userId: string } | null;
  let lastRejected: { reviewedAt: Date } | null;
  const prisma = {
    user: { findUniqueOrThrow: jest.fn(() => Promise.resolve(user)) },
    creatorProfile: { findUnique: jest.fn(() => Promise.resolve(taken)) },
    creatorApplication: {
      findFirst: jest.fn(() => Promise.resolve(lastRejected)),
      create: jest.fn(),
    },
    pincode: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { pincode: '682030', name: 'Kakkanad', district: 'Ernakulam', state: 'Kerala' },
        ]),
    },
    category: { count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([]) },
  };
  const storage = { exists: jest.fn().mockResolvedValue(true) };
  const service = new CreatorApplicationsService(
    prisma as unknown as PrismaService,
    { get: jest.fn(() => Promise.resolve(settings)) } as unknown as SettingsService,
    storage as unknown as StorageService,
    { consume: jest.fn() } as unknown as RateLimitService,
  );
  const input = {
    channelUrl: 'https://www.youtube.com/@Adhi',
    subscribers: 5000,
    screenshots: ['private/creator-applications/u1/a.png'],
    homePincode: '682030',
    categoryIds: ['0196f2a0-0000-7000-8000-000000000002'],
    bio: 'Food reels from Kochi',
    consent: true as const,
  };
  const NOW = new Date('2026-12-02T06:00:00Z');

  beforeEach(() => {
    jest.clearAllMocks();
    settings = { creatorsEnabled: true, creatorMinSubscribers: 1000, creatorReapplyDays: 30 };
    user = { role: 'user', creatorProfile: null, creatorApplications: [] };
    taken = null;
    lastRejected = null;
  });

  it('refuses below the minimum subscribers', async () => {
    await expect(failure(service.apply('u1', { ...input, subscribers: 999 }, NOW))).resolves.toBe(
      ErrorCode.CREATOR_MIN_SUBSCRIBERS,
    );
  });

  it('a channel belongs to one creator', async () => {
    taken = { userId: 'someone' };
    await expect(failure(service.apply('u1', input, NOW))).resolves.toBe(
      ErrorCode.CHANNEL_ALREADY_CREATOR,
    );
  });

  it('after a rejection, wait 30 days', async () => {
    lastRejected = { reviewedAt: new Date(NOW.getTime() - 5 * 86_400_000) };
    await expect(failure(service.apply('u1', input, NOW))).resolves.toBe(
      ErrorCode.CREATOR_REAPPLY_WAIT,
    );
  });

  it('only customer accounts; blocked users and existing creators can’t apply', async () => {
    user = { ...user, role: 'owner' };
    await expect(failure(service.apply('u1', input, NOW))).resolves.toBe(ErrorCode.FORBIDDEN);
    user = { role: 'user', creatorProfile: { status: 'blocked' }, creatorApplications: [] };
    await expect(failure(service.apply('u1', input, NOW))).resolves.toBe(ErrorCode.CREATOR_BLOCKED);
    user = { role: 'user', creatorProfile: null, creatorApplications: [{ id: 'p' }] };
    await expect(failure(service.apply('u1', input, NOW))).resolves.toBe(
      ErrorCode.CREATOR_APPLICATION_EXISTS,
    );
  });

  it('screenshots must be the user’s own private uploads', async () => {
    await expect(
      failure(
        service.apply(
          'u1',
          { ...input, screenshots: ['private/creator-applications/u2/x.png'] },
          NOW,
        ),
      ),
    ).resolves.toBe(ErrorCode.MEDIA_INVALID);
  });
});
