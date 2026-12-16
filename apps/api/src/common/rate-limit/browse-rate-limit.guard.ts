import { timingSafeEqual } from 'node:crypto';
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Env } from '../../config/env.schema';
import { clientInfo } from '../http/client-info';
import { RateLimitService } from './rate-limit.service';

/** Header the web app's server sends with SSR_BROWSE_KEY. */
export const SSR_KEY_HEADER = 'x-adsapp-ssr-key';

/**
 * Per-IP limit on the public `/browse/*` routes (audit P1/P2/N3): feeds, shop
 * and video lists, banners, pages and appointment availability. A text search
 * (`q`) is not cached, so it has its own, tighter limit. IPv6 counts per /64.
 *
 * Server-rendered pages all come from the web container's one IP, so a
 * request with the web server's key (`SSR_BROWSE_KEY`, compared in constant
 * time) is not counted per IP: it counts against one platform-wide ceiling,
 * BROWSE_SSR_LIMIT_PER_MINUTE. Without the key set, nothing is exempt.
 */
@Injectable()
export class BrowseRateLimitGuard implements CanActivate {
  constructor(
    private readonly rateLimit: RateLimitService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();
    if (this.fromWebServer(req)) {
      await this.rateLimit.consume(
        'browse-ssr',
        this.config.get('BROWSE_SSR_LIMIT_PER_MINUTE', { infer: true }),
        60,
        'Too many requests. Please wait a moment.',
      );
      return true;
    }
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

  private fromWebServer(req: Request): boolean {
    const key = this.config.get('SSR_BROWSE_KEY', { infer: true });
    const sent = req.get(SSR_KEY_HEADER);
    if (!key || !sent) return false;
    const a = Buffer.from(sent);
    const b = Buffer.from(key);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}
