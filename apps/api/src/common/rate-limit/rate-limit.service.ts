import { isIPv4 } from 'node:net';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Env } from '../../config/env.schema';
import { REDIS } from '../../infra/redis/redis.module';
import { rateLimited } from '../errors/app-error';
import { ipKey } from './ip-key';

/** INCR + EXPIRE on first hit, atomically. Returns [count, ttlSeconds]. */
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('TTL', KEYS[1]) }
`;

export interface RateLimitRule {
  limit: number;
  windowSeconds: number;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  /** Seconds until the window resets. */
  retryAfter: number;
}

/**
 * Fixed-window counters in Valkey (`adsapp:rl:<key>`). Used for OTP sends,
 * login attempts, and later follow/claim/order limits.
 */
@Injectable()
export class RateLimitService {
  /** How many times the per-IP allowance an IPv4 address gets (IPV4_SHARED_FACTOR). */
  private readonly ipv4Factor: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Optional() config?: ConfigService<Env, true>,
  ) {
    this.ipv4Factor = config?.get('IPV4_SHARED_FACTOR', { infer: true }) ?? 1;
  }

  async hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const [count, ttl] = (await this.redis.eval(HIT_SCRIPT, 1, `rl:${key}`, windowSeconds)) as [
      number,
      number,
    ];
    return { allowed: count <= limit, count, retryAfter: ttl > 0 ? ttl : windowSeconds };
  }

  /** Counts a hit and throws RATE_LIMITED (429) when over the limit. */
  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
    message?: string,
  ): Promise<void> {
    const result = await this.hit(key, limit, windowSeconds);
    if (!result.allowed) throw rateLimited(result.retryAfter, message);
  }

  /**
   * Per-client-IP limit (IPv6 counted per /64, see ipKey); skipped when the IP
   * is unknown. An IPv4 address gets IPV4_SHARED_FACTOR times the limit: in
   * India most mobile and many broadband users share one public IPv4 address
   * (carrier-grade NAT), while an IPv6 /64 is one home or phone. The per-phone,
   * per-email and per-account limits stay the same for everyone.
   */
  async consumePerIp(
    action: string,
    ip: string | null,
    rule: RateLimitRule,
    message?: string,
  ): Promise<void> {
    const result = await this.hitPerIp(action, ip, rule);
    if (!result.allowed) throw rateLimited(result.retryAfter, message);
  }

  /**
   * Same counting as consumePerIp, without throwing: for endpoints that drop
   * excess requests silently. Always allowed when the IP is unknown.
   */
  async hitPerIp(action: string, ip: string | null, rule: RateLimitRule): Promise<RateLimitResult> {
    if (!ip) return { allowed: true, count: 0, retryAfter: 0 };
    const key = ipKey(ip);
    const limit = isIPv4(key) ? rule.limit * this.ipv4Factor : rule.limit;
    return this.hit(`ip:${action}:${key}`, limit, rule.windowSeconds);
  }

  /** Reads a counter without adding to it. */
  async peek(key: string): Promise<{ count: number; retryAfter: number }> {
    const redisKey = `rl:${key}`;
    const count = Number(await this.redis.get(redisKey));
    return { count, retryAfter: count > 0 ? Math.max(await this.redis.ttl(redisKey), 1) : 0 };
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(`rl:${key}`);
  }
}
