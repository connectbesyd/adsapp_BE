import { trackEventSchema } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { actorKey, EVENT_BUFFER_KEY, EventsService, visitKeySeconds } from './events.service';

const SHOP = '0196f2a0-0000-7000-8000-000000000001';
const OFFER = '0196f2a0-0000-7000-8000-000000000002';

describe('EventsService (rule 9)', () => {
  let firstVisitToday: boolean;
  let shopLive: boolean;
  let offerOfShop: boolean;
  let allowed: boolean;
  const redis = { set: jest.fn(), rpush: jest.fn() };
  const cache = { set: jest.fn(() => Promise.resolve(firstVisitToday ? 'OK' : null)) };
  const prisma = {
    shop: { findFirst: jest.fn(() => Promise.resolve(shopLive ? { id: SHOP } : null)) },
    offer: { findFirst: jest.fn(() => Promise.resolve(offerOfShop ? { id: OFFER } : null)) },
    item: { findFirst: jest.fn() },
  };
  const rateLimit = { hitPerIp: jest.fn(() => Promise.resolve({ allowed })) };
  const service = new EventsService(
    prisma as unknown as PrismaService,
    rateLimit as unknown as RateLimitService,
    redis as unknown as Redis,
    cache as unknown as Redis,
  );
  const client = { ip: '1.2.3.4', userAgent: 'test' };

  beforeEach(() => {
    jest.clearAllMocks();
    firstVisitToday = true;
    shopLive = true;
    offerOfShop = true;
    allowed = true;
  });

  it('refuses share events: shares are not counted (U-19)', () => {
    const share = trackEventSchema.safeParse({ type: 'share', shopId: SHOP, refId: OFFER });
    expect(share.success).toBe(false);
    const view = trackEventSchema.safeParse({ type: 'offer_view', shopId: SHOP, refId: OFFER });
    expect(view.success).toBe(true);
  });

  it('counts a visit once per person or device per shop per India day', async () => {
    await service.record({ shopId: SHOP, type: 'visit', actorKey: 'd:abc' });
    expect(cache.set).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^visit:${SHOP}:d:abc:\\d{4}-\\d{2}-\\d{2}$`)),
      '1',
      'EX',
      expect.any(Number),
      'NX',
    );
    expect(redis.rpush).toHaveBeenCalledWith(EVENT_BUFFER_KEY, expect.any(String));
    firstVisitToday = false;
    redis.rpush.mockClear();
    await service.record({ shopId: SHOP, type: 'visit', actorKey: 'd:abc' });
    expect(redis.rpush).not.toHaveBeenCalled();
  });

  it('visit markers go to the cache Valkey, never the noeviction one (SEC-3)', async () => {
    await service.record({ shopId: SHOP, type: 'visit', actorKey: 'd:abc' });
    expect(cache.set).toHaveBeenCalledTimes(1);
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('a visit marker lives until India midnight plus a grace hour', () => {
    // 2026-12-07 23:00 IST = 17:30 UTC: one hour to midnight, plus one hour.
    expect(visitKeySeconds('2026-12-07', new Date('2026-12-07T17:30:00Z'))).toBe(7200);
    // 00:00 IST: a full day plus one hour.
    expect(visitKeySeconds('2026-12-07', new Date('2026-12-06T18:30:00Z'))).toBe(86400 + 3600);
    // A late write for a day already over still gets a short life.
    expect(visitKeySeconds('2026-12-07', new Date('2026-12-08T12:00:00Z'))).toBe(60 + 3600);
  });

  it('browser events are limited per IP with the IPv4 shared factor (LIM-19)', async () => {
    await service.track({ type: 'visit', shopId: SHOP }, undefined, client);
    expect(rateLimit.hitPerIp).toHaveBeenCalledWith('track', '1.2.3.4', {
      limit: 120,
      windowSeconds: 60,
    });
  });

  it('browser events only for live shops and their own offers; excess is dropped silently', async () => {
    await service.track({ type: 'coupon_click', shopId: SHOP, refId: OFFER }, undefined, client);
    expect(redis.rpush).toHaveBeenCalledTimes(1);
    offerOfShop = false;
    await service.track({ type: 'coupon_click', shopId: SHOP, refId: OFFER }, undefined, client);
    shopLive = false;
    await service.track({ type: 'visit', shopId: SHOP }, undefined, client);
    allowed = false;
    shopLive = true;
    await service.track({ type: 'visit', shopId: SHOP }, undefined, client);
    expect(redis.rpush).toHaveBeenCalledTimes(1);
  });

  it('a recording failure never fails the request', async () => {
    redis.rpush.mockRejectedValueOnce(new Error('valkey down'));
    await expect(
      service.record({ shopId: SHOP, type: 'claim', actorKey: 'u1' }),
    ).resolves.toBeUndefined();
  });

  it('who counts: the account, else the device id, else a hash of IP and browser', () => {
    expect(actorKey('u1', 'dev123456', client)).toBe('u1');
    expect(actorKey(undefined, 'dev123456', client)).toBe('d:dev123456');
    expect(actorKey(undefined, null, client)).toMatch(/^a:[\w-]{22}$/);
  });
});
