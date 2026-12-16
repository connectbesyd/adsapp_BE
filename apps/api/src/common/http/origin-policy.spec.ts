import type { Request, Response } from 'express';
import { corsByRoute, isAdminPath, originAllowed, originGuard } from './origin-policy';

const ADMIN = 'https://admin.adsapp.in';
const ADMINS = [ADMIN];
const WEB = 'https://adsapp.in';

describe('origin policy (SEC-9)', () => {
  it('knows the admin routes', () => {
    expect(isAdminPath('/admin/shops')).toBe(true);
    expect(isAdminPath('/admin')).toBe(true);
    expect(isAdminPath('/admin?x=1')).toBe(true);
    expect(isAdminPath('/auth/admin/refresh')).toBe(true);
    expect(isAdminPath('/auth/refresh')).toBe(false);
    expect(isAdminPath('/administrator')).toBe(false);
    expect(isAdminPath('/browse/feed')).toBe(false);
  });

  it('the web app cannot call admin routes; the admin app cannot call the others', () => {
    expect(originAllowed('/auth/admin/refresh', WEB, ADMINS)).toBe(false);
    expect(originAllowed('/admin/shops', WEB, ADMINS)).toBe(false);
    expect(originAllowed('/admin/shops', ADMIN, ADMINS)).toBe(true);
    expect(originAllowed('/auth/refresh', ADMIN, ADMINS)).toBe(false);
    expect(originAllowed('/auth/refresh', WEB, ADMINS)).toBe(true);
  });

  it('requests without an Origin (webhooks, health checks) are not affected', () => {
    expect(originAllowed('/admin/shops', undefined, ADMINS)).toBe(true);
    expect(originAllowed('/webhooks/razorpay', undefined, ADMINS)).toBe(true);
  });

  it('the guard answers 403 FORBIDDEN and never reaches the route', () => {
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const res = { status } as unknown as Response;
    const next = jest.fn();
    const req = { originalUrl: '/auth/admin/refresh', headers: { origin: WEB } } as Request;
    originGuard(ADMINS)(req, res, next);
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(next).not.toHaveBeenCalled();
    originGuard(ADMINS)({ ...req, headers: { origin: ADMIN } } as Request, res, next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('CORS answers admin routes only for the admin origin, the rest only for the web', () => {
    const delegate = corsByRoute([WEB, ADMIN], ADMINS);
    const originFor = (url: string) => {
      let origin: unknown;
      delegate({ originalUrl: url, url } as Request, (_err, options) => {
        origin = options?.origin;
      });
      return origin;
    };
    expect(originFor('/admin/shops')).toEqual([ADMIN]);
    expect(originFor('/browse/feed')).toEqual([WEB]);
  });

  it('several admin origins (e.g. the panel opened over the LAN in development)', () => {
    const lan = 'http://192.168.1.5:3101';
    expect(originAllowed('/admin/shops', lan, [ADMIN, lan])).toBe(true);
    expect(originAllowed('/auth/refresh', lan, [ADMIN, lan])).toBe(false);
    expect(originAllowed('/admin/shops', 'http://192.168.1.5:3100', [ADMIN, lan])).toBe(false);
  });
});
