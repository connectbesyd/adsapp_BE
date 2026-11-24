import type Redis from 'ioredis';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { actorKey, EVENT_BUFFER_KEY, EventsService } from './events.service';

const SHOP = '0196f2a0-0000-7000-8000-000000000001';
const OFFER = '0196f2a0-0000-7000-8000-000000000002';

describe('EventsService (rule 9)', () => {
  let firstVisitToday: boolean;
  let shopLive: boolean;
  let offerOfShop: boolean;
  let allowed: boolean;
  const redis = {
    set: jest.fn(() => Promise.resolve(firstVisitToday ? 'OK' : null)),
    rpush: jest.fn(),
  };
  const prisma = {
    shop: { findFirst: jest.fn(() => Promise.resolve(shopLive ? { id: SHOP } : null)) },
    offer: { findFirst: jest.fn(() => Promise.resolve(offerOfShop ? { id: OFFER } : null)) },
    item: { findFirst: jest.fn() },
  };
  const rateLimit = { hit: jest.fn(() => Promise.resolve({ allowed })) };
  const service = new EventsService(
    prisma as unknown as PrismaService,
    rateLimit as unknown as RateLimitService,
    redis as unknown as Redis,
  );
  const client = { ip: '1.2.3.4', userAgent: 'test' };

  beforeEach(() => {
    jest.clearAllMocks();
    firstVisitToday = true;
    shopLive = true;
    offerOfShop = true;
    allowed = true;
  });

  it('counts a visit once per person or device per shop per India day', async () => {
    await service.record({ shopId: SHOP, type: 'visit', actorKey: 'd:abc' });
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^visit:${SHOP}:d:abc:\\d{4}-\\d{2}-\\d{2}$`)),
      '1',
      'EX',
      172800,
      'NX',
    );
    expect(redis.rpush).toHaveBeenCalledWith(EVENT_BUFFER_KEY, expect.any(String));
    firstVisitToday = false;
    redis.rpush.mockClear();
    await service.record({ shopId: SHOP, type: 'visit', actorKey: 'd:abc' });
    expect(redis.rpush).not.toHaveBeenCalled();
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
