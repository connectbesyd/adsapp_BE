import sharp from 'sharp';
import type { StorageService } from '../../../infra/storage/storage.module';
import { IMMUTABLE_CACHE, MediaProcessService } from './media-process.service';

const ID = '0195a1b2-0000-7000-8000-0000000000aa';
const key = `shops/s1/photo/${ID}`;
const incomingKey = `private/incoming/${key}.jpg`;
const job = { incomingKey, key, ext: 'jpg' as const, profile: 'photo' as const };

/** In-memory storage with the calls the worker makes. */
function memoryStorage() {
  const files = new Map<
    string,
    { body: Buffer; contentType?: string; public?: boolean; cacheControl?: string }
  >();
  const storage = {
    files,
    size: (k: string) => Promise.resolve(files.get(k)?.body.length ?? null),
    exists: (k: string) => Promise.resolve(files.has(k)),
    getObject: (k: string) => Promise.resolve(files.get(k)!.body),
    putObject: (
      k: string,
      body: Buffer,
      o: { contentType: string; public: boolean; cacheControl?: string },
    ) => {
      files.set(k, { body, ...o });
      return Promise.resolve();
    },
    delete: (k: string) => {
      files.delete(k);
      return Promise.resolve();
    },
  };
  return storage;
}

describe('MediaProcessService (worker side of confirm)', () => {
  it('writes public cached WebP sizes, keeps the original privately and clears the upload', async () => {
    const storage = memoryStorage();
    const jpeg = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: '#c33' },
    })
      .jpeg()
      .toBuffer();
    storage.files.set(incomingKey, { body: jpeg });
    const service = new MediaProcessService(storage as unknown as StorageService);

    await expect(service.run(job)).resolves.toEqual({ ok: true, width: 1200, height: 900 });
    for (const size of ['sm', 'md', 'lg']) {
      expect(storage.files.get(`${key}/${size}.webp`)).toMatchObject({
        contentType: 'image/webp',
        public: true,
        cacheControl: IMMUTABLE_CACHE,
      });
    }
    expect(storage.files.get(`private/originals/${key}.jpg`)).toMatchObject({
      public: false,
      body: jpeg,
    });
    expect(storage.files.has(incomingKey)).toBe(false);

    // Confirming the same upload again (double tap) is fine.
    await expect(service.run(job)).resolves.toMatchObject({ ok: true });
  });

  it('refuses a fake picture and deletes it', async () => {
    const storage = memoryStorage();
    storage.files.set(incomingKey, { body: Buffer.from('<?php echo 1; ?>') });
    const service = new MediaProcessService(storage as unknown as StorageService);
    await expect(service.run(job)).resolves.toMatchObject({ ok: false, reason: 'not_image' });
    expect([...storage.files.keys()]).toEqual([]);
  });

  it('reports an upload that never arrived', async () => {
    const service = new MediaProcessService(memoryStorage() as unknown as StorageService);
    await expect(service.run(job)).resolves.toMatchObject({ ok: false, reason: 'missing' });
  });
});
