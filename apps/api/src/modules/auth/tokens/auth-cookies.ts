import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';
import { type Env } from '../../../config/env.schema';
import { COOKIES } from '../auth.constants';
import type { SessionKind } from './token.service';

const NAMES: Record<SessionKind, string> = {
  user: COOKIES.USER_REFRESH,
  staff: COOKIES.STAFF_REFRESH,
  admin: COOKIES.ADMIN_REFRESH,
};

/** Refresh cookies are sent only to the auth routes that read them. */
const PATHS: Record<SessionKind, string> = {
  user: '/auth',
  staff: '/auth/staff',
  admin: '/auth/admin',
};

/**
 * The refresh token lives in an httpOnly, SameSite=Lax cookie (Secure outside
 * local development). The web app (adsapp.in) and API (api.adsapp.in) are
 * same-site, so `fetch(..., { credentials: 'include' })` sends it.
 */
@Injectable()
export class AuthCookies {
  private readonly secure: boolean;

  constructor(config: ConfigService<Env, true>) {
    const env = config.get('NODE_ENV', { infer: true });
    this.secure = env !== 'development' && env !== 'test';
  }

  read(req: Request, kind: SessionKind): string | undefined {
    const value: unknown = (req.cookies as Record<string, unknown> | undefined)?.[NAMES[kind]];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  set(res: Response, kind: SessionKind, token: string, expiresAt: Date): void {
    res.cookie(NAMES[kind], token, { ...this.options(kind), expires: expiresAt });
  }

  clear(res: Response, kind: SessionKind): void {
    res.clearCookie(NAMES[kind], this.options(kind));
  }

  private options(kind: SessionKind): CookieOptions {
    return { httpOnly: true, secure: this.secure, sameSite: 'lax', path: PATHS[kind] };
  }
}
