import type { AlertService } from '../../../infra/alerts/alerts.module';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { StorageService, StoredObject } from '../../../infra/storage/storage.module';
import { MediaSweepService } from './media-sweep.service';

const NOW = new Date('2026-12-07T00:00:00Z');
const OLD = new Date('2026-12-01T00:00:00Z');
const FRESH = new Date('2026-12-06T23:00:00Z');
const id = (n: number) => `0195a1b2-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe('MediaSweepService (daily clean-up of unused files)', () => {
  let stored: StoredObject[];
  const deleted: string[] = [];
  const storage = {
    // `for await` also takes a plain generator.
    list: function* (prefix: string) {
      yield stored.filter((o) => o.key.startsWith(prefix));
    },
    delete: (k: string) => {
      deleted.push(k);
      return Promise.resolve();
    },
  };
  const rows = { logo: `shops/s1/logo/${id(1)}`, photo: `shops/s1/photo/${id(2)}.jpg` };
  const prisma = {
    shop: {
      findMany: () =>
        Promise.resolve([
          { logo: rows.logo, signboardPhoto: null, bannerImage: null, photos: [rows.photo] },
        ]),
    },
    item: { findMany: () => Promise.resolve([]) },
    offer: { findMany: () => Promise.resolve([]) },
    banner: { findMany: () => Promise.resolve([]) },
    localEvent: { findMany: () => Promise.resolve([]) },
    report: { findMany: () => Promise.resolve([]) },
    reelRequest: { findMany: () => Promise.resolve([]) },
  };
  const alerts = { send: jest.fn() };
  const service = new MediaSweepService(
    prisma as unknown as PrismaService,
    storage as unknown as StorageService,
    alerts as unknown as AlertService,
  );
  const file = (key: string, lastModified = OLD): StoredObject => ({ key, size: 1, lastModified });

  beforeEach(() => {
    deleted.length = 0;
    alerts.send.mockClear();
  });

  it('deletes only old files no row points to, and old unconfirmed uploads', async () => {
    const replaced = `shops/s1/logo/${id(3)}`;
    stored = [
      file(`${rows.logo}/sm.webp`),
      file(`${rows.logo}/md.webp`),
      file(`private/originals/${rows.logo}.png`),
      file(rows.photo),
      file(`${replaced}/md.webp`),
      file(`private/originals/${replaced}.jpg`),
      file(`shops/s1/photo/${id(4)}/md.webp`, FRESH), // just confirmed, form not saved yet
      file(`private/incoming/shops/s1/logo/${id(5)}.jpg`),
      file(`private/incoming/shops/s1/logo/${id(6)}.jpg`, FRESH),
      file(`private/creator-applications/u1/${id(7)}.png`), // never looked at
    ];
    await expect(service.sweep(NOW)).resolves.toEqual({ scanned: 9, deleted: 3, aborted: false });
    expect(deleted.sort()).toEqual(
      [
        `${replaced}/md.webp`,
        `private/originals/${replaced}.jpg`,
        `private/incoming/shops/s1/logo/${id(5)}.jpg`,
      ].sort(),
    );
  });

  it('stops and alerts instead of deleting most of the files', async () => {
    stored = Array.from({ length: 300 }, (_, i) => file(`shops/s9/photo/${id(100 + i)}/md.webp`));
    await expect(service.sweep(NOW)).resolves.toMatchObject({ deleted: 0, aborted: true });
    expect(deleted).toEqual([]);
    expect(alerts.send).toHaveBeenCalled();
  });
});
