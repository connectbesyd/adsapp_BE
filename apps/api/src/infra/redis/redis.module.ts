import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import { type Env } from '../../config/env.schema';
import { createRedisClient } from './redis.factory';

/** Injection token for the shared Valkey client (OTP, rate limits, queues' helpers). */
export const REDIS = Symbol('REDIS');

/**
 * Injection token for the browse cache (audit P1/N3). With REDIS_CACHE_URL it
 * is its own client on a separate `allkeys-lru` instance; without it, the same
 * client as REDIS. Only ever store data here that can be recomputed.
 */
export const CACHE_REDIS = Symbol('CACHE_REDIS');

@Injectable()
class RedisShutdown implements OnApplicationShutdown {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CACHE_REDIS) private readonly cache: Redis,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit();
    if (this.cache !== this.redis) await this.cache.quit();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): Redis =>
        createRedisClient(config.get('REDIS_URL', { infer: true }), {
          keyPrefix: 'adsapp:',
        }),
    },
    {
      provide: CACHE_REDIS,
      inject: [ConfigService, REDIS],
      useFactory: (config: ConfigService<Env, true>, shared: Redis): Redis => {
        const url = config.get('REDIS_CACHE_URL', { infer: true });
        return url ? createRedisClient(url, { keyPrefix: 'adsapp:' }) : shared;
      },
    },
    RedisShutdown,
  ],
  exports: [REDIS, CACHE_REDIS],
})
export class RedisModule {}
