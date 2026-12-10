import { Logger } from '@nestjs/common';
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
    get: jest.fn((key: string) => Promise.resolve(counts.get(key) ?? null)),
    ttl: jest.fn(() => Promise.resolve(600)),
  };
}

const config = (ipv4Factor: number, networkFactor = 10) =>
  ({
    get: jest.fn((key: string) => (key === 'IPV6_NETWORK_FACTOR' ? networkFactor : ipv4Factor)),
  }) as unknown as ConfigService<Env, true>;

async function allowed(
  service: RateLimitService,
  ip: string,
  tries: number,
  perNetwork = false,
): Promise<number> {
  let ok = 0;
  for (let i = 0; i < tries; i++) {
    try {
      await service.consumePerIp('otp-send', ip, { limit: 3, windowSeconds: 600, perNetwork });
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

describe('RateLimitService.consumePerIp (perNetwork: IPv6 /48, audit SEC-2)', () => {
  it('every /64 of one /48 shares IPV6_NETWORK_FACTOR times the limit', async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(5, 2));
    let ok = 0;
    // 10 different /64s of one tunnel /48, 3 tries each: the /48 allows 3 × 2 = 6.
    for (let n = 0; n < 10; n++) ok += await allowed(service, `2001:db8:abcd:${n}::1`, 3, true);
    expect(ok).toBe(6);
    // Every try its /64 allowed is counted on the /48, refused or not.
    expect(redis.counts.get('rl:ip:otp-send:2001:db8:abcd::/48')).toBe(30);
  });

  it('another /48 has its own allowance', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis, config(5, 2));
    await expect(allowed(service, '2001:db8:abcd:1::1', 3, true)).resolves.toBe(3);
    await expect(allowed(service, '2001:db8:abcd:2::1', 3, true)).resolves.toBe(3);
    await expect(allowed(service, '2001:db8:abcd:3::1', 3, true)).resolves.toBe(0);
    await expect(allowed(service, '2001:db8:beef:1::1', 3, true)).resolves.toBe(3);
  });

  it("requests a /64 refuses don't use up the /48", async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(5, 2));
    await expect(allowed(service, '2001:db8:abcd:1::1', 50, true)).resolves.toBe(3);
    expect(redis.counts.get('rl:ip:otp-send:2001:db8:abcd::/48')).toBe(3);
    await expect(allowed(service, '2001:db8:abcd:2::1', 3, true)).resolves.toBe(3); // neighbour
  });

  it('without perNetwork only the /64 is counted', async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(5, 2));
    let ok = 0;
    for (let n = 0; n < 10; n++) ok += await allowed(service, `2001:db8:abcd:${n}::1`, 3);
    expect(ok).toBe(30);
    expect([...redis.counts.keys()].some((k) => k.endsWith('/48'))).toBe(false);
  });

  it('IPv4 has no network counter', async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(5, 2));
    await expect(allowed(service, '203.0.113.7', 20, true)).resolves.toBe(15);
    expect([...redis.counts.keys()]).toEqual(['rl:ip:otp-send:203.0.113.7']);
  });

  it('without config the /48 gets 50 times the limit', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis);
    let ok = 0;
    for (let n = 0; n < 60; n++) ok += await allowed(service, `2001:db8:abcd:${n}::1`, 3, true);
    expect(ok).toBe(150);
  });

  it('logs once per window when a /48 reaches its limit', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis, config(5, 1));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    for (let n = 0; n < 5; n++) await allowed(service, `2001:db8:abcd:${n}::1`, 3, true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('ip:otp-send:2001:db8:abcd::/48');
    warn.mockRestore();
  });
});

describe('RateLimitService.limitFailuresPerIp (count only wrong codes)', () => {
  const rule = { limit: 3, windowSeconds: 600, perNetwork: true };
  const wrong = () => Promise.reject(new Error('OTP_INVALID'));
  const right = () => Promise.resolve('ok');

  async function attempts(
    service: RateLimitService,
    ip: string,
    attempt: () => Promise<string>,
    tries: number,
  ): Promise<string[]> {
    const results: string[] = [];
    for (let i = 0; i < tries; i++) {
      results.push(
        await service
          .limitFailuresPerIp('otp-verify', ip, rule, attempt)
          .catch((e: Error & { code?: string }) => e.code ?? e.message),
      );
    }
    return results;
  }

  it('never counts right codes: a crowd on one IP is not stopped', async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(1));
    const results = await attempts(service, '203.0.113.7', right, 50);
    expect(results.every((r) => r === 'ok')).toBe(true);
    expect(redis.eval).not.toHaveBeenCalled();
  });

  it('counts wrong codes and refuses at the limit without running the attempt', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis, config(1));
    const attempt = jest.fn(wrong);
    const results = await attempts(service, '203.0.113.7', attempt, 5);
    expect(results).toEqual([
      'OTP_INVALID',
      'OTP_INVALID',
      'OTP_INVALID',
      'RATE_LIMITED',
      'RATE_LIMITED',
    ]);
    expect(attempt).toHaveBeenCalledTimes(3);
    // A right code from the same IP is refused too until the window ends.
    await expect(attempts(service, '203.0.113.7', right, 1)).resolves.toEqual(['RATE_LIMITED']);
  });

  it('IPv4 gets IPV4_SHARED_FACTOR times the wrong codes', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis, config(5));
    const results = await attempts(service, '203.0.113.7', wrong, 20);
    expect(results.filter((r) => r === 'OTP_INVALID')).toHaveLength(15);
  });

  it('counts wrong codes per IPv6 /48 too', async () => {
    const service = new RateLimitService(fakeRedis() as unknown as Redis, config(5, 2));
    let wrongs = 0;
    for (let n = 0; n < 10; n++) {
      const results = await attempts(service, `2001:db8:abcd:${n}::1`, wrong, 3);
      wrongs += results.filter((r) => r === 'OTP_INVALID').length;
    }
    expect(wrongs).toBe(6); // 3 × 2 for the whole /48
  });

  it('an unknown IP is not limited', async () => {
    const redis = fakeRedis();
    const service = new RateLimitService(redis as unknown as Redis, config(1));
    await attempts(service, null as unknown as string, wrong, 10);
    expect(redis.eval).not.toHaveBeenCalled();
  });
});
