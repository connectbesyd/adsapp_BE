import { trackEventSchema } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { ConfigService } from '@nestjs/config';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Env } from '../../config/env.schema';
import type { AlertService } from '../../infra/alerts/alerts.module';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import {
  actorKey,
  EVENT_BUFFER_KEY,
  EventsService,
  GUEST_VISITORS_PER_IP,
  visitKeySeconds,
} from './events.service';

const SHOP = '0196f2a0-0000-7000-8000-000000000001';
const OFFER = '0196f2a0-0000-7000-8000-000000000002';

describe('EventsService (rule 9)', () => {
  let firstVisitToday: boolean;
  let shopLive: boolean;
  let offerOfShop: boolean;
  let allowed: boolean;
  let bufferLength: number;
  let guestVisitorsFromIp: number;
  const BUFFER_MAX = 50_000;
  const redis = {
    set: jest.fn(() => Promise.resolve<'OK' | null>('OK')),
    rpush: jest.fn(() => Promise.resolve(bufferLength)),
    ltrim: jest.fn(),
  };
  const cache = {
    set: jest.fn(() => Promise.resolve(firstVisitToday ? 'OK' : null)),
    incr: jest.fn(() => Promise.resolve(++guestVisitorsFromIp)),
    expire: jest.fn(),
  };
  const prisma = {
    shop: { findFirst: jest.fn(() => Promise.resolve(shopLive ? { id: SHOP } : null)) },
    offer: { findFirst: jest.fn(() => Promise.resolve(offerOfShop ? { id: OFFER } : null)) },
    item: { findFirst: jest.fn() },
  };
  const rateLimit = {
    hitPerIp: jest.fn(() => Promise.resolve({ allowed })),
    // IPv4 gets IPV4_SHARED_FACTOR (5 here) times the allowance.
    limitForIp: jest.fn((ip: string, limit: number) => (ip.includes('.') ? limit * 5 : limit)),
  };
  const alerts = { send: jest.fn(() => Promise.resolve()) };
  const config = { get: jest.fn(() => BUFFER_MAX) };
  const service = new EventsService(
    prisma as unknown as PrismaService,
    rateLimit as unknown as RateLimitService,
    redis as unknown as Redis,
    cache as unknown as Redis,
    alerts as unknown as AlertService,
    config as unknown as ConfigService<Env, true>,
  );
  const client = { ip: '1.2.3.4', userAgent: 'test' };

  beforeEach(() => {
    jest.clearAllMocks();
    firstVisitToday = true;
    shopLive = true;
    offerOfShop = true;
    allowed = true;
    bufferLength = 1;
    guestVisitorsFromIp = 0;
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

  it('guests: at most 20 new visitors per shop per day from one IPv6 /64 (SEC-3)', async () => {
    const ipv6 = { ip: '2001:db8::1', userAgent: 'test' };
    for (let i = 0; i < GUEST_VISITORS_PER_IP + 5; i += 1) {
      await service.track(
        { type: 'visit', shopId: SHOP, deviceId: `fake-device-${i}` },
        undefined,
        ipv6,
      );
    }
    expect(redis.rpush).toHaveBeenCalledTimes(GUEST_VISITORS_PER_IP);
    expect(cache.incr).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^visitip:${SHOP}:2001:db8:0:0::/64:\\d{4}-\\d{2}-\\d{2}$`)),
    );
    expect(cache.expire).toHaveBeenCalledTimes(1);
  });

  it('guests: an IPv4 address (carrier NAT) gets the shared factor: 100 visitors', async () => {
    for (let i = 0; i < 105; i += 1) {
      await service.track(
        { type: 'visit', shopId: SHOP, deviceId: `fake-device-${i}` },
        undefined,
        client,
      );
    }
    expect(redis.rpush).toHaveBeenCalledTimes(100);
  });

  it('logged-in visitors are never capped per IP', async () => {
    for (let i = 0; i < 30; i += 1) {
      await service.track({ type: 'visit', shopId: SHOP }, `user-${i}`, {
        ip: '2001:db8::1',
        userAgent: null,
      });
    }
    expect(cache.incr).not.toHaveBeenCalled();
    expect(redis.rpush).toHaveBeenCalledTimes(30);
  });

  it('a repeat visit never uses up the guest cap', async () => {
    firstVisitToday = false;
    await service.track(
      { type: 'visit', shopId: SHOP, deviceId: 'same-device' },
      undefined,
      client,
    );
    expect(cache.incr).not.toHaveBeenCalled();
  });

  it('the buffer keeps only the newest EVENT_BUFFER_MAX events (LIM-6)', async () => {
    bufferLength = BUFFER_MAX;
    await service.record({ shopId: SHOP, type: 'claim', actorKey: 'u1' });
    expect(redis.ltrim).not.toHaveBeenCalled();
    bufferLength = BUFFER_MAX + 1;
    await service.record({ shopId: SHOP, type: 'claim', actorKey: 'u1' });
    expect(redis.ltrim).toHaveBeenCalledWith(EVENT_BUFFER_KEY, -BUFFER_MAX, -1);
  });

  it('a full buffer alerts Discord at most once an hour', async () => {
    bufferLength = BUFFER_MAX + 10;
    redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);
    await service.record({ shopId: SHOP, type: 'claim', actorKey: 'u1' });
    await service.record({ shopId: SHOP, type: 'claim', actorKey: 'u1' });
    expect(redis.set).toHaveBeenCalledWith('alert:event-buffer-full', '1', 'EX', 3600, 'NX');
    expect(alerts.send).toHaveBeenCalledTimes(1);
    expect(redis.ltrim).toHaveBeenCalledTimes(2);
  });

  it('who counts: the account, else the device id, else a hash of IP and browser', () => {
    expect(actorKey('u1', 'dev123456', client)).toBe('u1');
    expect(actorKey(undefined, 'dev123456', client)).toBe('d:dev123456');
    expect(actorKey(undefined, null, client)).toMatch(/^a:[\w-]{22}$/);
  });
});
