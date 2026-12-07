import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Env } from '../../config/env.schema';
import { RateLimitService } from './rate-limit.service';

/** Valkey stand-in for the INCR + EXPIRE script: counts per key. */
function fakeRedis() {
  const counts = new Map<string, number>();
  return {
    counts,
    eval: jest.fn((_script: string, _n: number, key: string, window: number) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return Promise.resolve([counts.get(key), window]);
    }),
  };
}

const config = (factor: number) =>
  ({ get: jest.fn(() => factor) }) as unknown as ConfigService<Env, true>;

async function allowed(service: RateLimitService, ip: string, tries: number): Promise<number> {
  let ok = 0;
  for (let i = 0; i < tries; i++) {
    try {
      await service.consumePerIp('otp-send', ip, { limit: 3, windowSeconds: 600 });
      ok++;
    } catch {
      // RATE_LIMITED
    }
  }
  return ok;
}

describe('RateLimitService.consumePerIp (shared IPv4)', () => {
  it('an IPv4 address gets IPV4_SHARED_FACTOR times the limit', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis, config(5));
    await expect(allowed(service, '203.0.113.7', 20)).resolves.toBe(15);
  });

  it('an IPv4-mapped IPv6 address counts as IPv4', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis, config(5));
    await expect(allowed(service, '::ffff:203.0.113.7', 20)).resolves.toBe(15);
  });

  it('IPv6 keeps the base limit, counted per /64', async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(5));
    await expect(allowed(service, '2001:db8:1:2::a', 2)).resolves.toBe(2);
    await expect(allowed(service, '2001:db8:1:2::b', 5)).resolves.toBe(1); // same /64
    expect([...redis.counts.keys()]).toEqual(['rl:ip:otp-send:2001:db8:1:2::/64']);
  });

  it('without config (or factor 1) every address gets the base limit', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis);
    await expect(allowed(service, '203.0.113.7', 10)).resolves.toBe(3);
  });

  it('an unknown IP is not limited', async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(5));
    await service.consumePerIp('otp-send', null, { limit: 1, windowSeconds: 60 });
    expect(redis.eval).not.toHaveBeenCalled();
  });
});
