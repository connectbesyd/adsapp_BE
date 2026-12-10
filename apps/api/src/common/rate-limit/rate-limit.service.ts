import { isIPv4 } from 'node:net';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Env } from '../../config/env.schema';
import { REDIS } from '../../infra/redis/redis.module';
import { rateLimited } from '../errors/app-error';
import { ipKey, ipNetworkKey } from './ip-key';

/** INCR + EXPIRE on first hit, atomically. Returns [count, ttlSeconds]. */
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('TTL', KEYS[1]) }
`;

export interface RateLimitRule {
  limit: number;
  windowSeconds: number;
  /**
   * Also count the whole IPv6 /48, at IPV6_NETWORK_FACTOR times the limit
   * (audit SEC-2). For routes that cost money or guess secrets (OTP, logins);
   * not for browsing, where one busy carrier /48 holds many real users.
   */
  perNetwork?: boolean;
}

/** One counter a per-IP limit uses: the address (IPv6 /64) or its whole /48. */
interface IpCounter {
  key: string;
  limit: number;
  network: boolean;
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
  private readonly logger = new Logger(RateLimitService.name);
  /** How many times the per-IP allowance an IPv4 address gets (IPV4_SHARED_FACTOR). */
  private readonly ipv4Factor: number;
  /** How many times the per-IP allowance a whole IPv6 /48 gets (IPV6_NETWORK_FACTOR). */
  private readonly networkFactor: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Optional() config?: ConfigService<Env, true>,
  ) {
    this.ipv4Factor = config?.get('IPV4_SHARED_FACTOR', { infer: true }) ?? 1;
    this.networkFactor = config?.get('IPV6_NETWORK_FACTOR', { infer: true }) ?? 50;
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
   * (carrier-grade NAT), while an IPv6 /64 is one home or phone. With
   * `rule.perNetwork` the IPv6 /48 is counted too (IPV6_NETWORK_FACTOR times
   * the limit), because a free tunnel gives one person 65,536 /64s (audit
   * SEC-2). The per-phone, per-email and per-account limits stay the same for
   * everyone.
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
   * excess requests silently. Always allowed when the IP is unknown. The /48
   * is counted only for requests its /64 allowed, so one device that keeps
   * trying after its own limit can't use up its neighbours' shared allowance.
   */
  async hitPerIp(action: string, ip: string | null, rule: RateLimitRule): Promise<RateLimitResult> {
    let result: RateLimitResult = { allowed: true, count: 0, retryAfter: 0 };
    for (const counter of this.ipCounters(action, ip, rule)) {
      result = await this.hit(counter.key, counter.limit, rule.windowSeconds);
      if (!result.allowed) {
        // Once per window, so a busy carrier block that real people share shows in the logs.
        if (counter.network && result.count === counter.limit + 1) {
          this.logger.warn(
            `IPv6 network ${counter.key} reached its limit of ${counter.limit} per ${rule.windowSeconds} s`,
          );
        }
        return result;
      }
    }
    return result;
  }

  /**
   * A per-IP limit that counts only failures (wrong codes, wrong passwords):
   * refuses while the IP (or its /48) is at the limit, runs `attempt`, and
   * counts it only if it throws. A crowd on one IP (college Wi-Fi, a carrier
   * block) that types its codes right is never stopped; guessing is.
   */
  async limitFailuresPerIp<T>(
    action: string,
    ip: string | null,
    rule: RateLimitRule,
    attempt: () => Promise<T>,
  ): Promise<T> {
    for (const counter of this.ipCounters(action, ip, rule)) {
      const { count, retryAfter } = await this.peek(counter.key);
      if (count >= counter.limit) throw rateLimited(retryAfter);
    }
    try {
      return await attempt();
    } catch (error) {
      await this.hitPerIp(action, ip, rule);
      throw error;
    }
  }

  /** The address's counter, then (rule.perNetwork, IPv6) its /48's; none for an unknown IP. */
  private ipCounters(action: string, ip: string | null, rule: RateLimitRule): IpCounter[] {
    if (!ip) return [];
    const key = ipKey(ip);
    const counters = [
      { key: `ip:${action}:${key}`, limit: this.limitForIp(key, rule.limit), network: false },
    ];
    const network = rule.perNetwork ? ipNetworkKey(key) : null;
    if (network) {
      counters.push({
        key: `ip:${action}:${network}`,
        limit: rule.limit * this.networkFactor,
        network: true,
      });
    }
    return counters;
  }

  /** A per-IP allowance for this IP (or its `ipKey`): IPV4_SHARED_FACTOR times higher for IPv4. */
  limitForIp(ip: string, limit: number): number {
    return isIPv4(ipKey(ip)) ? limit * this.ipv4Factor : limit;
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
