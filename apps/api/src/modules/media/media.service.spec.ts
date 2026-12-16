import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { StorageService } from '../../infra/storage/storage.module';
import { MediaService } from './media.service';

const ID = '0195a1b2-0000-7000-8000-0000000000aa';
const PREFIX = 'shops/s1/logo/';
const key = `${PREFIX}${ID}`;
const incoming = `private/incoming/${key}.jpg`;

describe('MediaService (confirm and saved-key checks)', () => {
  const files = new Set<string>();
  const storage = {
    presignPutPrivate: jest.fn((k: string) =>
      Promise.resolve({ uploadUrl: `put:${k}`, headers: {}, expiresIn: 600 }),
    ),
    exists: jest.fn((k: string) => Promise.resolve(files.has(k))),
    media: (k: string) => ({ key: k, url: `cdn/${k}/md.webp`, sizes: { sm: '', md: '', lg: '' } }),
  };
  let outcome: () => Promise<unknown>;
  const queue = {
    add: jest.fn(() => Promise.resolve({ id: 'j1', waitUntilFinished: () => outcome() })),
  };
  const rateLimit = { consume: jest.fn() };
  const service = new MediaService(
    storage as unknown as StorageService,
    rateLimit as never,
    {} as never,
    queue as never,
    { add: jest.fn().mockResolvedValue({}) } as never,
  );
  // No Valkey in unit tests: stand in for QueueEvents.
  (service as unknown as { events: Promise<unknown> }).events = Promise.resolve({});
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => 'ok',
      (e: AppError) => ({ code: e.code, details: e.details }),
    );

  beforeEach(() => {
    files.clear();
    jest.clearAllMocks();
    outcome = () => Promise.resolve({ ok: true, width: 600, height: 600 });
  });

  it('issues a private upload into the holding area with a new key', async () => {
    const ticket = await service.ticket(PREFIX, 'image/png', 1234);
    expect(ticket.key).toMatch(new RegExp(`^private/incoming/${PREFIX}[0-9a-f-]{36}\\.png$`));
    expect(storage.presignPutPrivate).toHaveBeenCalledWith(ticket.key, 'image/png', 1234);
  });

  it('confirms through the worker and returns the image to save', async () => {
    await expect(service.confirm('shop:s1', incoming, PREFIX, 'logo')).resolves.toMatchObject({
      key,
    });
    expect(queue.add).toHaveBeenCalledWith(
      'media.process',
      { incomingKey: incoming, key, ext: 'jpg', profile: 'logo' },
      expect.objectContaining({ attempts: 1 }),
    );
    expect(rateLimit.consume).toHaveBeenCalledWith(
      'media-confirm:shop:s1',
      120,
      3600,
      expect.any(String),
    );
  });

  it('refuses a key issued for another shop or field without queueing anything', async () => {
    await expect(
      failure(service.confirm('shop:s2', incoming, 'shops/s2/logo/', 'logo')),
    ).resolves.toEqual({
      code: ErrorCode.MEDIA_INVALID,
      details: { field: 'key', reason: 'missing' },
    });
    await expect(
      failure(service.confirm('shop:s1', incoming, 'shops/s1/photo/', 'photo')),
    ).resolves.toMatchObject({
      code: ErrorCode.MEDIA_INVALID,
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('passes on why the worker refused the picture', async () => {
    outcome = () => Promise.resolve({ ok: false, reason: 'too_small', message: 'Too small.' });
    await expect(failure(service.confirm('shop:s1', incoming, PREFIX, 'logo'))).resolves.toEqual({
      code: ErrorCode.MEDIA_INVALID,
      details: { field: 'key', reason: 'too_small' },
    });
  });

  it('answers MEDIA_NOT_READY when the worker is slow, down or crashed', async () => {
    outcome = () => Promise.reject(new Error('Job wait media.process timed out before finishing'));
    await expect(
      failure(service.confirm('shop:s1', incoming, PREFIX, 'logo')),
    ).resolves.toMatchObject({
      code: ErrorCode.MEDIA_NOT_READY,
    });
  });

  it('saves only images of this prefix whose files are there', async () => {
    files.add(`${key}/md.webp`);
    await expect(service.assertImages(PREFIX, [key], 'logo')).resolves.toBeUndefined();
    // A key in the old single-file form is refused.
    files.add(`${PREFIX}${ID.replace('aa', 'bb')}.jpg`);
    await expect(
      failure(service.assertImages(PREFIX, [`${PREFIX}${ID.replace('aa', 'bb')}.jpg`], 'logo')),
    ).resolves.toMatchObject({ code: ErrorCode.MEDIA_INVALID });
    await expect(
      failure(service.assertImages(PREFIX, ['shops/s2/logo/x'], 'logo')),
    ).resolves.toEqual({
      code: ErrorCode.MEDIA_INVALID,
      details: { field: 'logo' },
    });
    // Right shape, but never confirmed (no WebP sizes).
    await expect(
      failure(service.assertImages(PREFIX, [`${PREFIX}${ID.replace('aa', 'cc')}`], 'logo')),
    ).resolves.toEqual({
      code: ErrorCode.MEDIA_INVALID,
      details: { field: 'logo', reason: 'missing' },
    });
  });
});
