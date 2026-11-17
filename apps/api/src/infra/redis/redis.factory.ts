import Redis, { type RedisOptions } from 'ioredis';

/**
 * Creates an ioredis client for Valkey. `rediss://` URLs (managed Valkey)
 * enable TLS automatically.
 */
export function createRedisClient(url: string, options: RedisOptions = {}): Redis {
  return new Redis(url, {
    lazyConnect: false,
    enableReadyCheck: true,
    ...options,
  });
}
