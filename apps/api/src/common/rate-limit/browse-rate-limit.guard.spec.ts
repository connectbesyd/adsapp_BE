import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import type { RateLimitService } from './rate-limit.service';
import { BrowseRateLimitGuard } from './browse-rate-limit.guard';

describe('BrowseRateLimitGuard (audit P1/N3)', () => {
  const rateLimit = { consumePerIp: jest.fn() };
  const config = {
    get: jest.fn((k: string) => (k === 'BROWSE_RATE_LIMIT_PER_MINUTE' ? 120 : 30)),
  };
  const guard = new BrowseRateLimitGuard(
    rateLimit as unknown as RateLimitService,
    config as unknown as ConfigService<Env, true>,
  );
  const ctx = (query: Record<string, unknown>) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ ip: '203.0.113.7', query, get: () => undefined }),
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => jest.clearAllMocks());

  it('counts every browse request per IP', async () => {
    await expect(guard.canActivate(ctx({ lat: '12.9' }))).resolves.toBe(true);
    expect(rateLimit.consumePerIp).toHaveBeenCalledTimes(1);
    expect(rateLimit.consumePerIp).toHaveBeenCalledWith(
      'browse',
      '203.0.113.7',
      { limit: 120, windowSeconds: 60 },
      expect.any(String),
    );
  });

  it('a text search also counts against the tighter search limit', async () => {
    await guard.canActivate(ctx({ q: 'biryani' }));
    expect(rateLimit.consumePerIp).toHaveBeenLastCalledWith(
      'browse-search',
      '203.0.113.7',
      { limit: 30, windowSeconds: 60 },
      expect.any(String),
    );
    rateLimit.consumePerIp.mockClear();
    await guard.canActivate(ctx({ q: '  ' }));
    expect(rateLimit.consumePerIp).toHaveBeenCalledTimes(1); // blank q is no search
  });

  it('over the limit: the RATE_LIMITED error goes through', async () => {
    rateLimit.consumePerIp.mockRejectedValueOnce(new Error('RATE_LIMITED'));
    await expect(guard.canActivate(ctx({}))).rejects.toThrow('RATE_LIMITED');
  });
});
