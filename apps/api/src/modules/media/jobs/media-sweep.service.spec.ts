import type { AlertService } from '../../../infra/alerts/alerts.module';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import type { StorageService, StoredObject } from '../../../infra/storage/storage.module';
import { MediaSweepService } from './media-sweep.service';

const NOW = new Date('2026-12-07T00:00:00Z');
const OLD = new Date('2026-12-01T00:00:00Z');
const FRESH = new Date('2026-12-06T23:00:00Z');
const id = (n: number) => `0195a1b2-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe('MediaSweepService (clean-up of unused files)', () => {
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
    deleteMany: (keys: string[]) => {
      deleted.push(...keys);
      return Promise.resolve([]);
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

  it('sweeps one owner folder: the replaced photo goes, other shops are not looked at', async () => {
    const replaced = `shops/s1/logo/${id(3)}`;
    stored = [
      file(`${rows.logo}/md.webp`),
      file(`${replaced}/md.webp`),
      file(`private/originals/${replaced}.jpg`),
      file(`shops/s2/logo/${id(8)}/md.webp`),
    ];
    await expect(service.sweepOwner('shops/s1/', NOW)).resolves.toEqual({
      scanned: 3,
      deleted: 2,
      aborted: false,
    });
    expect(deleted.sort()).toEqual(
      [`${replaced}/md.webp`, `private/originals/${replaced}.jpg`].sort(),
    );
  });

  it('refuses anything that is not an owner folder', async () => {
    await expect(service.sweepOwner('private/', NOW)).rejects.toThrow(/owner folder/);
    await expect(service.sweepOwner('shops/s1/logo/', NOW)).rejects.toThrow(/owner folder/);
  });
});

describe('MediaSweepService at scale (LIM-10)', () => {
  it('reads the rows of a few hundred owners at a time, never all of them', async () => {
    const owners = Array.from({ length: 450 }, (_, i) => `shop${String(i).padStart(3, '0')}`);
    const stored = owners.map((o) => ({
      key: `shops/${o}/logo/${id(1)}/md.webp`,
      size: 1,
      lastModified: OLD,
    }));
    const asked: number[] = [];
    const prisma = {
      shop: {
        findMany: (args: { where: { id: { in: string[] } } }) => {
          asked.push(args.where.id.in.length);
          return Promise.resolve(
            args.where.id.in.map((o) => ({
              logo: `shops/${o}/logo/${id(1)}`,
              signboardPhoto: null,
              bannerImage: null,
              photos: [],
            })),
          );
        },
      },
      item: { findMany: () => Promise.resolve([]) },
      offer: { findMany: () => Promise.resolve([]) },
      banner: { findMany: () => Promise.resolve([]) },
      reelRequest: { findMany: () => Promise.resolve([]) },
    };
    const storage = {
      list: function* (prefix: string) {
        // Pages of 100, like S3's (smaller) pages.
        const mine = stored.filter((o) => o.key.startsWith(prefix));
        for (let i = 0; i < mine.length; i += 100) yield mine.slice(i, i + 100);
      },
      deleteMany: jest.fn(),
    };
    const service = new MediaSweepService(
      prisma as unknown as PrismaService,
      storage as unknown as StorageService,
      { send: jest.fn() } as unknown as AlertService,
    );
    await expect(service.sweep(NOW)).resolves.toEqual({ scanned: 450, deleted: 0, aborted: false });
    expect(asked).toEqual([200, 200, 50]);
  });

  it('deletes one by one when the store refuses batch deletes', async () => {
    const gone: string[] = [];
    const storage = {
      list: function* (prefix: string) {
        yield [`shops/s1/logo/${id(3)}/md.webp`, `shops/s1/logo/${id(4)}/md.webp`]
          .filter((k) => k.startsWith(prefix))
          .map((key) => ({ key, size: 1, lastModified: OLD }));
      },
      deleteMany: () => Promise.reject(new Error('NotImplemented')),
      delete: (k: string) => {
        gone.push(k);
        return Promise.resolve();
      },
    };
    const prisma = {
      shop: { findMany: () => Promise.resolve([]) },
      item: { findMany: () => Promise.resolve([]) },
      offer: { findMany: () => Promise.resolve([]) },
      banner: { findMany: () => Promise.resolve([]) },
      reelRequest: { findMany: () => Promise.resolve([]) },
    };
    const service = new MediaSweepService(
      prisma as unknown as PrismaService,
      storage as unknown as StorageService,
      { send: jest.fn() } as unknown as AlertService,
    );
    await expect(service.sweepOwner('shops/s1/', NOW)).resolves.toMatchObject({ deleted: 2 });
    expect(gone).toHaveLength(2);
  });
});
