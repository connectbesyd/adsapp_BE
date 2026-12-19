import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { StorageService } from '../../infra/storage/storage.module';
import { isImageKey } from '../media/media-keys';
import { MediaService } from '../media/media.service';
import { eventPhotoPrefix, eventState } from './local-events.mapper';
import { LocalEventsService, lockedChanges } from './local-events.service';

const DAY = 86_400_000;
const now = Date.now();
const photo = 'events/u1/0195a1b2-0000-7000-8000-0000000000aa';
const input = {
  title: 'Onam fair',
  description: 'Games, food stalls and music.',
  startsAt: new Date(now + DAY),
  endsAt: new Date(now + 2 * DAY),
  location: { lat: 10.0, lng: 76.3 },
  placeName: 'Town hall grounds',
  category: 'contest' as const,
  images: [photo],
  tagMyShop: false,
};
const user = { id: 'u1', role: 'user' as const };
const owner = { id: 'u1', role: 'owner' as const };

describe('LocalEventsService (U-31, U-32)', () => {
  let event: Record<string, unknown> | null;
  /** A poster with a phone verified by WhatsApp code (needed to post, 16 Dec 2026). */
  const poster = { canPostEvents: true, phone: '+919000000001', phoneVerifiedAt: new Date() };
  const db = {
    localEvent: {
      create: jest.fn().mockResolvedValue({ id: 'e1' }),
      findFirst: jest.fn(() => Promise.resolve(event)),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    shop: { findUnique: jest.fn() },
    user: { findUnique: jest.fn().mockResolvedValue(poster) },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'e1', lat: 10.0, lng: 76.3 }]),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const settings = { get: jest.fn().mockResolvedValue({ eventMaxDays: 30 }) };
  const rateLimit = { consume: jest.fn() };
  const storage = {
    media: (k: string) => ({ key: k, url: k, sizes: { sm: k, md: k, lg: k } }),
    exists: jest.fn().mockResolvedValue(true),
  } as unknown as StorageService;
  const service = new LocalEventsService(
    prisma as unknown as PrismaService,
    storage,
    rateLimit as unknown as RateLimitService,
    settings as unknown as SettingsService,
    new MediaService(
      storage,
      rateLimit as never,
      {} as never,
      {} as never,
      { add: () => Promise.resolve() } as never,
    ),
  );
  const errorCode = (p: Promise<unknown>) => p.catch((e: AppError) => e.code);
  const row = (extra: Record<string, unknown> = {}) => ({
    id: 'e1',
    userId: 'u1',
    shopId: null,
    shop: null,
    payments: [],
    ...input,
    status: 'draft',
    statusReason: null,
    likeCount: 0,
    wentLiveAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...extra,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    event = row();
  });

  it('saves a draft at the point, anywhere in India', async () => {
    const view = await service.create(user, input);
    const [args] = db.localEvent.create.mock.calls[0] as unknown as [{ data: object }];
    expect(args.data).toMatchObject({ userId: 'u1', images: [photo] });
    expect(db.$executeRaw).toHaveBeenCalled();
    expect(view.state).toBe('draft');
    expect(view.paid).toBe(false);
  });

  it('a poster a manager blocked cannot start events (A-11b)', async () => {
    db.user.findUnique.mockResolvedValueOnce({ ...poster, canPostEvents: false });
    await expect(errorCode(service.create(user, input))).resolves.toBe(
      ErrorCode.EVENT_POSTING_BLOCKED,
    );
    expect(db.localEvent.create).not.toHaveBeenCalled();
  });

  it('posting needs a phone verified by a WhatsApp code: create and photo uploads', async () => {
    db.user.findUnique.mockResolvedValueOnce({ ...poster, phone: null, phoneVerifiedAt: null });
    await expect(errorCode(service.create(user, input))).resolves.toBe(
      ErrorCode.PHONE_NOT_VERIFIED,
    );
    db.user.findUnique.mockResolvedValueOnce({ ...poster, phoneVerifiedAt: null });
    await expect(
      errorCode(service.upload('u1', { contentType: 'image/jpeg', size: 1000 })),
    ).resolves.toBe(ErrorCode.PHONE_NOT_VERIFIED);
    expect(db.localEvent.create).not.toHaveBeenCalled();
    expect(rateLimit.consume).not.toHaveBeenCalled();
  });

  it('needs 1 to 3 photos uploaded by the poster', async () => {
    await expect(errorCode(service.create(user, { ...input, images: [] }))).resolves.toBe(
      ErrorCode.EVENT_IMAGE_REQUIRED,
    );
    await expect(
      errorCode(service.create(user, { ...input, images: ['events/someone-else/x.jpg'] })),
    ).resolves.toBe(ErrorCode.MEDIA_INVALID);
    expect(db.localEvent.create).not.toHaveBeenCalled();
  });

  it('must end in the future and within the admin limit', async () => {
    const tooLate = new Date(now + 31 * DAY);
    await expect(errorCode(service.create(user, { ...input, endsAt: tooLate }))).resolves.toBe(
      ErrorCode.EVENT_DATES_INVALID,
    );
    settings.get.mockResolvedValueOnce({ eventMaxDays: 40 });
    await expect(service.create(user, { ...input, endsAt: tooLate })).resolves.toBeDefined();
    await expect(
      errorCode(
        service.create(user, {
          ...input,
          startsAt: new Date(now - 2 * DAY),
          endsAt: new Date(now - DAY),
        }),
      ),
    ).resolves.toBe(ErrorCode.EVENT_DATES_INVALID);
  });

  it('needs a place in India', async () => {
    await expect(
      errorCode(service.create(user, { ...input, location: { lat: 51.5, lng: -0.12 } })),
    ).resolves.toBe(ErrorCode.OUTSIDE_SERVICE_AREA);
  });

  it('only owners can tag their own shop', async () => {
    await expect(errorCode(service.create(user, { ...input, tagMyShop: true }))).resolves.toBe(
      ErrorCode.VALIDATION_FAILED,
    );
    db.shop.findUnique.mockResolvedValueOnce({ id: 'shop-1' });
    await service.create(owner, { ...input, tagMyShop: true });
    const [args] = db.localEvent.create.mock.calls[0] as unknown as [{ data: object }];
    expect(args.data).toMatchObject({ shopId: 'shop-1' });
    expect(db.shop.findUnique).toHaveBeenCalledWith({
      where: { ownerId: 'u1' },
      select: { id: true },
    });
  });

  it('once paid, only title, description, photos and type can change', async () => {
    event = row({ status: 'live', wentLiveAt: new Date() });
    await expect(
      errorCode(service.replace(user, 'e1', { ...input, placeName: 'Somewhere else' })),
    ).resolves.toBe(ErrorCode.EVENT_LOCKED);
    await expect(
      errorCode(service.replace(user, 'e1', { ...input, endsAt: new Date(now + 3 * DAY) })),
    ).resolves.toBe(ErrorCode.EVENT_LOCKED);
    expect(db.localEvent.update).not.toHaveBeenCalled();

    const photo2 = 'events/u1/0195a1b2-0000-7000-8000-0000000000bb';
    await service.replace(user, 'e1', {
      ...input,
      title: 'Onam fair 2026',
      images: [photo2],
      category: 'music',
    });
    expect(db.localEvent.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: {
        title: 'Onam fair 2026',
        description: input.description,
        images: [photo2],
        category: 'music',
      },
    });
    // The date check doesn't run again on a paid event.
    expect(settings.get).not.toHaveBeenCalled();
  });

  it("a removed event can't be edited; a draft edit is conditional on still being a draft", async () => {
    event = row({ status: 'removed' });
    await expect(errorCode(service.replace(user, 'e1', input))).resolves.toBe(
      ErrorCode.EVENT_STATE_INVALID,
    );
    event = row();
    db.localEvent.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(errorCode(service.replace(user, 'e1', input))).resolves.toBe(
      ErrorCode.EVENT_STATE_INVALID,
    );
    const [args] = db.localEvent.updateMany.mock.calls[0] as unknown as [{ where: object }];
    expect(args.where).toEqual({ id: 'e1', userId: 'u1', status: 'draft' });
  });

  it("someone else's event is 404 on edit, even with the owner's photo keys (TEST-13)", async () => {
    event = null; // findFirst({ id, userId: 'u2' }) finds nothing
    const stranger = { id: 'u2', role: 'user' as const };
    await expect(errorCode(service.replace(stranger, 'e1', input))).resolves.toBe(
      ErrorCode.NOT_FOUND,
    );
  });

  it('deletes only your own event', async () => {
    db.localEvent.deleteMany.mockResolvedValueOnce({ count: 0 });
    await expect(errorCode(service.remove('u2', 'e1'))).resolves.toBe(ErrorCode.NOT_FOUND);
    expect(db.localEvent.deleteMany).toHaveBeenCalledWith({ where: { id: 'e1', userId: 'u2' } });
  });
});

describe('event rules', () => {
  it('a live or paused event past its end is ended', () => {
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + DAY);
    expect(eventState({ status: 'live', endsAt: past })).toBe('ended');
    expect(eventState({ status: 'paused', endsAt: past })).toBe('ended');
    expect(eventState({ status: 'live', endsAt: future })).toBe('live');
    expect(eventState({ status: 'draft', endsAt: past })).toBe('draft');
    expect(eventState({ status: 'removed', endsAt: future })).toBe('removed');
  });

  it('lists exactly the locked fields an edit would change', () => {
    const current = { ...input, shopId: null };
    expect(lockedChanges(current, input.location, input, null)).toEqual([]);
    expect(
      lockedChanges(
        current,
        input.location,
        { ...input, location: { lat: 10.01, lng: 76.3 } },
        's1',
      ),
    ).toEqual(['location', 'tagMyShop']);
  });

  it('accepts only photo keys issued to this user', () => {
    expect(isImageKey(photo, eventPhotoPrefix('u1'))).toBe(true);
    expect(
      isImageKey('events/u1/0195a1b2-0000-7000-8000-0000000000aa', eventPhotoPrefix('u1')),
    ).toBe(true);
    expect(isImageKey(photo, eventPhotoPrefix('u2'))).toBe(false);
    expect(isImageKey('events/u1/../x.jpg', eventPhotoPrefix('u1'))).toBe(false);
  });
});
