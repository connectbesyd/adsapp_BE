import type {
  CorsOptions,
  CorsOptionsDelegate,
} from '@nestjs/common/interfaces/external/cors-options.interface';
import { type ApiErrorBody, ErrorCode } from '@adsapp/shared';
import type { NextFunction, Request, Response } from 'express';

/**
 * Admin routes take requests only from the admin app; every other route only
 * from the web app (audit SEC-9). `adsapp.in`, `admin.adsapp.in` and
 * `api.adsapp.in` are one "site", so the admin refresh cookie is sent with
 * requests from the web app too: without this, a script injected into the web
 * app (an XSS bug) could refresh an admin session that is open in the same
 * browser and call /admin/* with it.
 *
 * Requests without an Origin header (webhooks, health checks, curl) are not
 * affected: browsers always send Origin on the cross-origin requests that
 * matter here, and every route still needs its token.
 */

/** `/admin…` and `/auth/admin…`: the admin panel's API. */
export function isAdminPath(url: string): boolean {
  return /^\/(?:auth\/)?admin(?:[/?#]|$)/.test(url);
}

/** True when a request from `origin` (if any) may call `url`. */
export function originAllowed(
  url: string,
  origin: string | undefined,
  adminOrigins: readonly string[],
): boolean {
  if (!origin) return true;
  return isAdminPath(url) === adminOrigins.includes(origin);
}

/** CORS per route: admin routes answer only the admin origin, the rest only the other allowed origins. */
export function corsByRoute(
  allowed: readonly string[],
  adminOrigins: readonly string[],
): CorsOptionsDelegate<Request> {
  const admin = allowed.filter((o) => adminOrigins.includes(o));
  const web = allowed.filter((o) => !adminOrigins.includes(o));
  return (req, callback) => {
    const options: CorsOptions = {
      origin: isAdminPath(req.originalUrl ?? req.url) ? admin : web,
      credentials: true,
    };
    callback(null, options);
  };
}

/** Refuses a request whose Origin may not call this route (403 FORBIDDEN). */
export function originGuard(adminOrigins: readonly string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (originAllowed(req.originalUrl, req.headers.origin, adminOrigins)) {
      next();
      return;
    }
    const body: ApiErrorBody = {
      code: ErrorCode.FORBIDDEN,
      message: 'This app cannot call this part of the API.',
    };
    res.status(403).json(body);
  };
}
