import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { BROWSE_PAGE_SIZE } from '@adsapp/shared';
import type Redis from 'ioredis';
import { CACHE_REDIS } from '../../infra/redis/redis.module';
import { StorageService } from '../../infra/storage/storage.module';
import { packItem, unpackItem } from './browse-cache-codec';
import { paginate } from './browse-ranking';
import { ServiceAreas } from './service-areas';

/** One page of a ranked list (rule 1: 20 per page). */
export interface ListPage<T> {
  items: T[];
  page: number;
  hasMore: boolean;
}

/** First element of every cached list: marks that the list exists, even when it is empty. */
const LIST_HEAD = '1';

/** Rule 1: results are cached by rounded location + radius + filters for 60 s. */
export const BROWSE_CACHE_SECONDS = 60;
/** Single-flight (audit P1): one instance loads a missing list; others wait this long for it. */
const FILL_LOCK_SECONDS = 10;
const FILL_WAIT_MS = 100;
const FILL_WAIT_STEPS = 30;

/**
 * The browse cache (rule 1, audit P1/N3) on its own Valkey client
 * (`CACHE_REDIS`, an allkeys-lru instance): ranked lists around a rounded
 * point, kept 60 s. Long lists are stored one item per list element and read
 * a page at a time; short ones (banners) as one value.
 */
@Injectable()
export class BrowseCache {
  constructor(
    @Inject(CACHE_REDIS) private readonly cache: Redis,
    private readonly storage: StorageService,
    private readonly areas: ServiceAreas,
  ) {}

  /** Lists being computed by this process, by cache key, so parallel misses share one load. */
  private readonly loading = new Map<string, Promise<unknown>>();

  /**
   * One page of a ranked list around a rounded point (rule 1). Points no area
   * can reach get an empty page at once; a text search (`q` in params) is
   * computed each time, never cached, so free text can't create cache keys
   * (audit P1/N3); everything else is cached for 60 s (`cachedPage`).
   */
  async nearbyPage<T>(
    kind: string,
    p: { lat: number; lng: number },
    radiusKm: number,
    params: object,
    page: number,
    load: () => Promise<T[]>,
  ): Promise<ListPage<T>> {
    if (!(await this.areas.reaches(p, radiusKm * 1000))) return { items: [], page, hasMore: false };
    const search = (params as { q?: unknown }).q;
    if (typeof search === 'string' && search) return paginate(await load(), page);
    return this.cachedPage(kind, { p, r: radiusKm, ...params }, page, load);
  }

  /**
   * A page of the whole ranked list, from a Valkey list (head marker, then one
   * packed item per element) or computed and stored for 60 s. Single-flight
   * like `cached`: parallel misses in this process share one load, and across
   * instances the first takes a short lock while the others wait for the list.
   */
  async cachedPage<T>(
    kind: string,
    params: object,
    page: number,
    load: () => Promise<T[]>,
  ): Promise<ListPage<T>> {
    const key = cacheKey(`${kind}:list`, params);
    const hit = await this.readPage<T>(key, page);
    if (hit) return hit;
    let running = this.loading.get(key) as Promise<T[] | null> | undefined;
    if (!running) {
      running = this.fillList(key, load).finally(() => this.loading.delete(key));
      this.loading.set(key, running);
    }
    const list = await running;
    if (list) return paginate(list, page);
    return (await this.readPage<T>(key, page)) ?? paginate(await load(), page);
  }

  /** Page n of a cached list, or null when the list isn't cached. */
  private async readPage<T>(key: string, page: number): Promise<ListPage<T> | null> {
    const start = 1 + (page - 1) * BROWSE_PAGE_SIZE;
    // One more than a page tells whether another page follows.
    const replies = await this.cache
      .multi()
      .lindex(key, 0)
      .lrange(key, start, start + BROWSE_PAGE_SIZE)
      .exec();
    const head = replies?.[0]?.[1] as string | null | undefined;
    if (head !== LIST_HEAD) return null;
    const raw = (replies?.[1]?.[1] as string[] | undefined) ?? [];
    return {
      items: raw
        .slice(0, BROWSE_PAGE_SIZE)
        .map((r) => unpackItem<T>(r, (k) => this.storage.media(k))),
      page,
      hasMore: raw.length > BROWSE_PAGE_SIZE,
    };
  }

  /**
   * Loads and stores a list; null when another instance stored it while this
   * one waited (read it from the cache).
   */
  private async fillList<T>(key: string, load: () => Promise<T[]>): Promise<T[] | null> {
    const lock = `${key}:lock`;
    const mine = (await this.cache.set(lock, '1', 'EX', FILL_LOCK_SECONDS, 'NX')) === 'OK';
    if (!mine) {
      for (let i = 0; i < FILL_WAIT_STEPS; i++) {
        await new Promise((resolve) => setTimeout(resolve, FILL_WAIT_MS));
        if ((await this.cache.lindex(key, 0)) === LIST_HEAD) return null;
      }
    }
    try {
      const list = await load();
      await this.cache
        .multi()
        .del(key)
        .rpush(key, LIST_HEAD, ...list.map(packItem))
        .expire(key, BROWSE_CACHE_SECONDS)
        .exec();
      return list;
    } finally {
      if (mine) await this.cache.del(lock);
    }
  }

  /**
   * A whole short list (banners: at most MAX_BANNERS_SHOWN) around a rounded
   * point, with the same area gate, search rule and 60 s cache as `nearbyPage`.
   */
  async nearby<T>(
    kind: string,
    p: { lat: number; lng: number },
    radiusKm: number,
    params: object,
    load: () => Promise<T[]>,
  ): Promise<T[]> {
    if (!(await this.areas.reaches(p, radiusKm * 1000))) return [];
    const search = (params as { q?: unknown }).q;
    if (typeof search === 'string' && search) return load();
    return this.cached(kind, { p, r: radiusKm, ...params }, load);
  }

  /**
   * Whole filtered + ranked list from the cache Valkey, or computed and stored
   * for 60 s. Single-flight: parallel misses in this process share one load,
   * and across instances the first takes a short lock while the others wait
   * for its value (and load it themselves if it doesn't come).
   */
  async cached<T>(kind: string, params: object, load: () => Promise<T>): Promise<T> {
    const key = cacheKey(kind, params);
    const hit = await this.cache.get(key);
    if (hit) return JSON.parse(hit) as T;
    const running = this.loading.get(key);
    if (running) return running as Promise<T>;
    const filling = this.fill(key, load).finally(() => this.loading.delete(key));
    this.loading.set(key, filling);
    return filling;
  }

  private async fill<T>(key: string, load: () => Promise<T>): Promise<T> {
    const lock = `${key}:lock`;
    const mine = (await this.cache.set(lock, '1', 'EX', FILL_LOCK_SECONDS, 'NX')) === 'OK';
    if (!mine) {
      for (let i = 0; i < FILL_WAIT_STEPS; i++) {
        await new Promise((resolve) => setTimeout(resolve, FILL_WAIT_MS));
        const hit = await this.cache.get(key);
        if (hit) return JSON.parse(hit) as T;
      }
    }
    try {
      const value = await load();
      await this.cache.set(key, JSON.stringify(value), 'EX', BROWSE_CACHE_SECONDS);
      return value;
    } finally {
      if (mine) await this.cache.del(lock);
    }
  }
}

function cacheKey(kind: string, params: object): string {
  return `browse:${kind}:${createHash('sha1').update(JSON.stringify(params)).digest('hex')}`;
}
