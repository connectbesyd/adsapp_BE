import type { Media } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { StorageService } from '../../infra/storage/storage.module';
import { BrowseCache } from './browse-cache';
import { packItem, unpackItem } from './browse-cache-codec';
import type { ServiceAreas } from './service-areas';

/** A tiny in-memory stand-in for the cache Valkey: strings, lists and MULTI. */
function fakeCache() {
  const data = new Map<string, string | string[]>();
  const list = (k: string) => (Array.isArray(data.get(k)) ? (data.get(k) as string[]) : null);
  const ops = {
    get: (k: string) => (typeof data.get(k) === 'string' ? (data.get(k) as string) : null),
    set: (k: string, v: string, ...opts: unknown[]) => {
      if (opts.includes('NX') && data.has(k)) return null;
      data.set(k, v);
      return 'OK';
    },
    del: (k: string) => (data.delete(k) ? 1 : 0),
    lindex: (k: string, i: number) => list(k)?.[i] ?? null,
    lrange: (k: string, a: number, b: number) => list(k)?.slice(a, b + 1) ?? [],
    rpush: (k: string, ...v: string[]) => {
      data.set(k, [...(list(k) ?? []), ...v]);
      return list(k)!.length;
    },
    expire: () => 1,
  };
  type Op = keyof typeof ops;
  const wrap = Object.fromEntries(
    Object.entries(ops).map(([name, fn]) => [
      name,
      jest.fn((...args: unknown[]) =>
        Promise.resolve((fn as (...a: unknown[]) => unknown)(...args)),
      ),
    ]),
  ) as Record<Op, jest.Mock>;
  const multi = jest.fn(() => {
    const queued: [Op, unknown[]][] = [];
    const chain: Record<string, unknown> = {
      exec: () =>
        Promise.resolve(
          queued.map(([name, args]) => [
            null,
            (ops[name] as (...a: unknown[]) => unknown)(...args),
          ]),
        ),
    };
    for (const name of Object.keys(ops) as Op[]) {
      chain[name] = (...args: unknown[]) => {
        queued.push([name, args]);
        return chain;
      };
    }
    return chain;
  });
  return { data, multi, ...wrap };
}

const media = (key: string): Media => ({
  key,
  url: `https://cdn/${key}/md.webp`,
  sizes: {
    sm: `https://cdn/${key}/sm.webp`,
    md: `https://cdn/${key}/md.webp`,
    lg: `https://cdn/${key}/lg.webp`,
  },
});

describe('BrowseCache (rule 1, audit P1/N3)', () => {
  let cache: ReturnType<typeof fakeCache>;
  let reaches: boolean;
  let browse: BrowseCache;
  const p = { lat: 9.98, lng: 76.28 };
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ n: i + 1 }));

  beforeEach(() => {
    cache = fakeCache();
    reaches = true;
    browse = new BrowseCache(cache as unknown as Redis, { media } as unknown as StorageService, {
      reaches: jest.fn(() => Promise.resolve(reaches)),
    });
  });

  describe('nearbyPage (long lists, read a page at a time)', () => {
    it('a point no area reaches: an empty page, without loading or caching', async () => {
      reaches = false;
      const load = jest.fn().mockResolvedValue(items(3));
      await expect(browse.nearbyPage('feed', p, 30, {}, 1, load)).resolves.toEqual({
        items: [],
        page: 1,
        hasMore: false,
      });
      expect(load).not.toHaveBeenCalled();
      expect(cache.multi).not.toHaveBeenCalled();
    });

    it('stores the list once and serves later pages from the cache', async () => {
      const load = jest.fn<Promise<{ n: number }[]>, []>().mockResolvedValue(items(45));
      const first = await browse.nearbyPage('feed', p, 5, { sort: 'popular' }, 1, load);
      expect(first.items).toEqual(items(20));
      expect(first.hasMore).toBe(true);

      const second = await browse.nearbyPage('feed', p, 5, { sort: 'popular' }, 2, load);
      const third = await browse.nearbyPage('feed', p, 5, { sort: 'popular' }, 3, load);
      expect(second.items.map((i) => i.n)).toEqual(
        items(40)
          .slice(20)
          .map((i) => i.n),
      );
      expect(second.hasMore).toBe(true);
      expect(third.items.map((i) => i.n)).toEqual([41, 42, 43, 44, 45]);
      expect(third.hasMore).toBe(false);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('a list of exactly one page has no next page', async () => {
      const load = jest.fn().mockResolvedValue(items(20));
      await browse.nearbyPage('feed', p, 5, {}, 1, load);
      const cached = await browse.nearbyPage('feed', p, 5, {}, 1, load);
      expect(cached.items).toHaveLength(20);
      expect(cached.hasMore).toBe(false);
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('an empty list is cached too (no DB query on every request)', async () => {
      const load = jest.fn().mockResolvedValue([]);
      await browse.nearbyPage('shops', p, 5, {}, 1, load);
      await expect(browse.nearbyPage('shops', p, 5, {}, 1, load)).resolves.toEqual({
        items: [],
        page: 1,
        hasMore: false,
      });
      expect(load).toHaveBeenCalledTimes(1);
    });

    it('a page past the end is empty', async () => {
      const load = jest.fn().mockResolvedValue(items(5));
      await browse.nearbyPage('feed', p, 5, {}, 1, load);
      await expect(browse.nearbyPage('feed', p, 5, {}, 4, load)).resolves.toEqual({
        items: [],
        page: 4,
        hasMore: false,
      });
    });

    it('photos are stored as keys and come back with their URLs', async () => {
      const load = jest
        .fn()
        .mockResolvedValue([{ id: 'a', poster: media('offers/x'), logo: null }]);
      await browse.nearbyPage('feed', p, 5, {}, 1, load);
      const stored = [...cache.data.values()].find(Array.isArray)!;
      expect(stored[1]).toBe('{"id":"a","poster":{"$m":"offers/x"},"logo":null}');
      const cached = await browse.nearbyPage('feed', p, 5, {}, 1, load);
      expect(cached.items).toEqual([{ id: 'a', poster: media('offers/x'), logo: null }]);
    });

    it('a text search is never cached', async () => {
      const load = jest.fn().mockResolvedValue(items(3));
      await browse.nearbyPage('feed', p, 5, { q: 'biryani' }, 1, load);
      await browse.nearbyPage('feed', p, 5, { q: 'biryani' }, 1, load);
      expect(load).toHaveBeenCalledTimes(2);
      expect(cache.multi).not.toHaveBeenCalled();
    });

    it('different params are different lists', async () => {
      const load = jest.fn().mockResolvedValue(items(1));
      await browse.nearbyPage('feed', p, 5, { sort: 'popular' }, 1, load);
      await browse.nearbyPage('feed', p, 5, { sort: 'newest' }, 1, load);
      await browse.nearbyPage('feed', p, 10, { sort: 'popular' }, 1, load);
      expect(load).toHaveBeenCalledTimes(3);
    });

    it('parallel misses in one process share one load and release the lock', async () => {
      let finish!: (v: { n: number }[]) => void;
      const load = jest.fn(() => new Promise<{ n: number }[]>((r) => (finish = r)));
      const a = browse.nearbyPage('shops', p, 5, {}, 1, load);
      const b = browse.nearbyPage('shops', p, 5, {}, 2, load);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      finish(items(25));
      const [pa, pb] = await Promise.all([a, b]);
      expect(pa.items).toHaveLength(20);
      expect(pb.items.map((i) => i.n)).toEqual([21, 22, 23, 24, 25]);
      expect(load).toHaveBeenCalledTimes(1);
      expect([...cache.data.keys()].some((k) => k.endsWith(':lock'))).toBe(false);
    });

    it('another instance is loading: wait for its list instead of hitting the DB', async () => {
      jest.useFakeTimers();
      try {
        const load = jest.fn().mockResolvedValue(items(1));
        const key = await listKeyOf('videos', { p, r: 5 });
        cache.data.set(`${key}:lock`, '1'); // held elsewhere
        const result = browse.nearbyPage('videos', p, 5, {}, 1, load);
        await jest.advanceTimersByTimeAsync(250);
        cache.data.set(key, ['1', packItem({ n: 8 })]); // the other instance stored it
        await jest.advanceTimersByTimeAsync(150);
        await expect(result).resolves.toEqual({ items: [{ n: 8 }], page: 1, hasMore: false });
        expect(load).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('nearby / cached (short whole lists: banners)', () => {
    it('a point no area reaches: empty, without loading or caching', async () => {
      reaches = false;
      const load = jest.fn().mockResolvedValue([1, 2]);
      await expect(browse.nearby('banners', p, 30, {}, load)).resolves.toEqual([]);
      expect(load).not.toHaveBeenCalled();
      expect(cache.set).not.toHaveBeenCalled();
    });

    it('caches a list for 60 s and serves it from the cache', async () => {
      const load = jest.fn().mockResolvedValue([1, 2]);
      await browse.nearby('banners', p, 5, {}, load);
      await expect(browse.nearby('banners', p, 5, {}, load)).resolves.toEqual([1, 2]);
      expect(load).toHaveBeenCalledTimes(1);
      expect(cache.set).toHaveBeenCalledWith(
        expect.stringMatching(/^browse:banners:/),
        '[1,2]',
        'EX',
        60,
      );
    });
  });
});

describe('browse cache codec', () => {
  it('round-trips items, nested photos and lists of photos', () => {
    const item = {
      offer: { poster: media('a'), images: [media('a'), media('b')], title: 'x' },
      shop: { logo: null, location: { lat: 1, lng: 2 } },
    };
    expect(unpackItem(packItem(item), media)).toEqual(item);
    expect(packItem(item).length).toBeLessThan(JSON.stringify(item).length / 2);
  });

  it('leaves look-alike objects alone', () => {
    const item = { key: 'k', url: 'u' }; // no sizes: not a photo
    expect(unpackItem(packItem(item), media)).toEqual(item);
    expect(unpackItem('{"$m":"k","other":1}', media)).toEqual({ $m: 'k', other: 1 });
  });
});

/** The list key `nearbyPage` uses, found by letting it store once in a scratch cache. */
async function listKeyOf(kind: string, params: object): Promise<string> {
  const probe = fakeCache();
  const c = new BrowseCache(
    probe as unknown as Redis,
    { media } as unknown as StorageService,
    {} as ServiceAreas,
  );
  await c.cachedPage(kind, params, 1, () => Promise.resolve([]));
  return [...probe.data.keys()].find((k) => !k.endsWith(':lock'))!;
}
