import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../../config/env.schema';
import { clientInfo } from '../http/client-info';
import { RateLimitService } from './rate-limit.service';

/**
 * Per-IP limit on the public `/browse/*` routes (audit P1/P2/N3): feeds, shop
 * and video lists, banners, pages and appointment availability. A text search
 * (`q`) is not cached, so it has its own, tighter limit. IPv6 counts per /64.
 */
@Injectable()
export class BrowseRateLimitGuard implements CanActivate {
  constructor(
    private readonly rateLimit: RateLimitService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    const { ip } = clientInfo(req);
    await this.rateLimit.consumePerIp(
      'browse',
      ip,
      {
        limit: this.config.get('BROWSE_RATE_LIMIT_PER_MINUTE', { infer: true }),
        windowSeconds: 60,
      },
      'Too many requests. Please wait a moment.',
    );
    const q = req.query.q;
    if (typeof q === 'string' && q.trim()) {
      await this.rateLimit.consumePerIp(
        'browse-search',
        ip,
        {
          limit: this.config.get('BROWSE_SEARCH_LIMIT_PER_MINUTE', { infer: true }),
          windowSeconds: 60,
        },
        'Too many searches. Please wait a moment.',
      );
    }
    return true;
  }
}
