import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../../infra/redis/redis.module';
import { rateLimited } from '../errors/app-error';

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
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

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

  /** Per-client-IP limit; skipped when the IP is unknown. */
  async consumePerIp(action: string, ip: string | null, rule: RateLimitRule): Promise<void> {
    if (ip) await this.consume(`ip:${action}:${ip}`, rule.limit, rule.windowSeconds);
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
