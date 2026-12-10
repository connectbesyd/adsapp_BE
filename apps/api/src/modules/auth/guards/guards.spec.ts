import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode, ShopPermission, type UserRole } from '@adsapp/shared';
import type Redis from 'ioredis';
import type { AppError } from '../../../common/errors/app-error';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import {
  type AuthedRequest,
  IS_OPTIONAL_AUTH,
  IS_PUBLIC,
  ROLES,
  SHOP_PERMISSION,
} from '../decorators';
import type { TokenService } from '../tokens/token.service';
import { AuthGuard } from './auth.guard';
import { forgetRole, roleKey } from './role-cache';
import { RolesGuard } from './roles.guard';
import { ShopAccessGuard } from './shop-access.guard';

const jwt = new JwtService({ secret: 'test-access-secret' });
const tokens = { verifyAccess: (t: string) => jwt.verifyAsync(t) } as unknown as TokenService;

function context(req: Partial<AuthedRequest>, metadata: Record<string, unknown> = {}) {
  const handler = () => undefined;
  Reflect.defineMetadata('__test__', true, handler);
  for (const [key, value] of Object.entries(metadata)) Reflect.defineMetadata(key, value, handler);
  return {
    getType: () => 'http',
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

const errorCode = (promise: Promise<unknown>) => promise.catch((e: AppError) => e.code);

describe('AuthGuard', () => {
  const guard = new AuthGuard(new Reflector(), tokens);
  const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

  it('requires a token by default', async () => {
    await expect(errorCode(guard.canActivate(context({ headers: {} })))).resolves.toBe(
      ErrorCode.UNAUTHORIZED,
    );
  });

  it('lets @Public() routes through without a token', async () => {
    await expect(guard.canActivate(context({ headers: {} }, { [IS_PUBLIC]: true }))).resolves.toBe(
      true,
    );
  });

  it('attaches the user from a valid token', async () => {
    const req = bearer(
      await jwt.signAsync({ sub: 'u1', role: 'owner', sid: 'f1' }),
    ) as AuthedRequest;
    await guard.canActivate(context(req));
    expect(req.user).toEqual({ id: 'u1', role: 'owner', sessionId: 'f1' });
  });

  it('lets guests through @OptionalAuth() routes', async () => {
    const req = { headers: {} } as AuthedRequest;
    await expect(guard.canActivate(context(req, { [IS_OPTIONAL_AUTH]: true }))).resolves.toBe(true);
    expect(req.user).toBeUndefined();
  });

  it('returns TOKEN_EXPIRED for an expired token, even on optional routes', async () => {
    const expired = await jwt.signAsync({ sub: 'u1', role: 'user', sid: 'f1' }, { expiresIn: -10 });
    await expect(
      errorCode(guard.canActivate(context(bearer(expired), { [IS_OPTIONAL_AUTH]: true }))),
    ).resolves.toBe(ErrorCode.TOKEN_EXPIRED);
  });

  it('rejects a token signed with another secret', async () => {
    const forged = await new JwtService({ secret: 'other' }).signAsync({
      sub: 'u1',
      role: 'super_admin',
      sid: 'f',
    });
    await expect(errorCode(guard.canActivate(context(bearer(forged))))).resolves.toBe(
      ErrorCode.UNAUTHORIZED,
    );
  });
});

describe('RolesGuard', () => {
  const findUnique = jest.fn();
  const guard = new RolesGuard(new Reflector(), {
    user: { findUnique },
  } as unknown as PrismaService);
  const req = () =>
    ({ user: { id: 'u1', role: 'super_admin' as const, sessionId: 'f1' } }) as AuthedRequest;

  beforeEach(() => findUnique.mockReset());

  it('ignores routes without @Roles', async () => {
    await expect(guard.canActivate(context(req()))).resolves.toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('uses the role from the database, not the token', async () => {
    // Token says super_admin, but the account was demoted to support.
    findUnique.mockResolvedValue({ role: 'support', status: 'active' });
    await expect(
      errorCode(guard.canActivate(context(req(), { [ROLES]: ['super_admin'] }))),
    ).resolves.toBe(ErrorCode.FORBIDDEN);
  });

  it('allows a matching role and refreshes req.user.role', async () => {
    findUnique.mockResolvedValue({ role: 'manager', status: 'active' });
    const r = req();
    await expect(
      guard.canActivate(context(r, { [ROLES]: ['super_admin', 'manager'] })),
    ).resolves.toBe(true);
    expect(r.user?.role).toBe('manager');
  });

  it('blocks disabled accounts immediately', async () => {
    findUnique.mockResolvedValue({ role: 'super_admin', status: 'blocked' });
    await expect(
      errorCode(guard.canActivate(context(req(), { [ROLES]: ['super_admin'] }))),
    ).resolves.toBe(ErrorCode.ACCOUNT_BLOCKED);
  });
});

describe('RolesGuard role cache (LIM-16)', () => {
  const findUnique = jest.fn();
  const store = new Map<string, string>();
  const cache = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
    set: jest.fn((k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve('OK');
    }),
    del: jest.fn((...keys: string[]) => {
      keys.forEach((k) => store.delete(k));
      return Promise.resolve(keys.length);
    }),
  };
  const guard = new RolesGuard(
    new Reflector(),
    { user: { findUnique } } as unknown as PrismaService,
    cache as unknown as Redis,
  );
  const as = (role: UserRole) => ({ user: { id: 'u1', role, sessionId: 'f1' } }) as AuthedRequest;
  const run = (r: AuthedRequest, roles: UserRole[]) =>
    guard.canActivate(context(r, { [ROLES]: roles }));

  beforeEach(() => {
    findUnique.mockReset();
    store.clear();
  });

  it('reads an active owner from the database once a minute, not on every request', async () => {
    findUnique.mockResolvedValue({ role: 'owner', status: 'active' });
    await expect(run(as('owner'), ['owner'])).resolves.toBe(true);
    await expect(run(as('owner'), ['owner'])).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledWith(roleKey('u1', 'owner'), 'owner', 'EX', 60);
  });

  it('never caches admins or accounts that are not active', async () => {
    findUnique.mockResolvedValue({ role: 'admin', status: 'active' });
    await run(as('admin'), ['admin']);
    await run(as('admin'), ['admin']);
    expect(findUnique).toHaveBeenCalledTimes(2);
    findUnique.mockResolvedValue({ role: 'user', status: 'blocked' });
    await expect(errorCode(run(as('user'), ['user']))).resolves.toBe(ErrorCode.ACCOUNT_BLOCKED);
    await expect(errorCode(run(as('user'), ['user']))).resolves.toBe(ErrorCode.ACCOUNT_BLOCKED);
    expect(store.size).toBe(0);
  });

  it('a new owner token reads the database, not the cached customer role', async () => {
    findUnique.mockResolvedValue({ role: 'user', status: 'active' });
    await run(as('user'), ['user']);
    findUnique.mockResolvedValue({ role: 'owner', status: 'active' });
    await expect(run(as('owner'), ['owner'])).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it('forgetRole (on every session revoke) makes a block count at once', async () => {
    findUnique.mockResolvedValue({ role: 'user', status: 'active' });
    await run(as('user'), ['user']);
    await forgetRole(cache as unknown as Redis, 'u1');
    findUnique.mockResolvedValue({ role: 'user', status: 'blocked' });
    await expect(errorCode(run(as('user'), ['user']))).resolves.toBe(ErrorCode.ACCOUNT_BLOCKED);
  });
});

describe('ShopAccessGuard (S-18)', () => {
  const findUnique = jest.fn();
  const guard = new ShopAccessGuard(new Reflector(), {
    user: { findUnique },
  } as unknown as PrismaService);
  const req = () =>
    ({ user: { id: 'u1', role: 'user' as const, sessionId: 'f1' } }) as AuthedRequest;
  const owner = { role: 'owner', status: 'active', shop: { id: 'shop-1' }, staffOf: null };
  const staff = { role: 'staff', status: 'active', shop: null, staffOf: { shopId: 'shop-1' } };
  const run = (r: AuthedRequest, permission: ShopPermission) =>
    guard.canActivate(context(r, { [SHOP_PERMISSION]: permission }));

  beforeEach(() => findUnique.mockReset());

  it('ignores routes without @ShopAccess', async () => {
    await expect(guard.canActivate(context(req()))).resolves.toBe(true);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('gives the owner every permission on their own shop', async () => {
    findUnique.mockResolvedValue(owner);
    for (const permission of Object.values(ShopPermission)) {
      const r = req();
      await expect(run(r, permission)).resolves.toBe(true);
      expect(r.shop).toEqual({ shopId: 'shop-1', role: 'owner' });
    }
  });

  it('lets staff manage items/offers/coupons, orders and redemptions', async () => {
    findUnique.mockResolvedValue(staff);
    for (const permission of [
      ShopPermission.VIEW_SHOP,
      ShopPermission.MANAGE_CATALOG,
      ShopPermission.HANDLE_ORDERS,
      ShopPermission.REDEEM_COUPONS,
    ]) {
      const r = req();
      await expect(run(r, permission)).resolves.toBe(true);
      expect(r.shop).toEqual({ shopId: 'shop-1', role: 'staff' });
    }
  });

  it('keeps staff out of the shop profile, insights, billing and staff management', async () => {
    findUnique.mockResolvedValue(staff);
    for (const permission of [
      ShopPermission.MANAGE_PROFILE,
      ShopPermission.VIEW_INSIGHTS,
      ShopPermission.MANAGE_BILLING,
      ShopPermission.MANAGE_STAFF,
    ]) {
      await expect(errorCode(run(req(), permission))).resolves.toBe(ErrorCode.FORBIDDEN);
    }
  });

  it('cuts off removed staff immediately (no shop_staff row)', async () => {
    findUnique.mockResolvedValue({ ...staff, staffOf: null });
    await expect(errorCode(run(req(), ShopPermission.REDEEM_COUPONS))).resolves.toBe(
      ErrorCode.FORBIDDEN,
    );
  });

  it('refuses staff disabled by a plan downgrade, until the plan allows them again', async () => {
    findUnique.mockResolvedValue({
      ...staff,
      staffOf: { shopId: 'shop-1', disabledAt: new Date() },
    });
    await expect(errorCode(run(req(), ShopPermission.REDEEM_COUPONS))).resolves.toBe(
      ErrorCode.STAFF_DISABLED,
    );
    findUnique.mockResolvedValue({ ...staff, staffOf: { shopId: 'shop-1', disabledAt: null } });
    await expect(run(req(), ShopPermission.REDEEM_COUPONS)).resolves.toBe(true);
  });

  it('sends an owner without a shop to the wizard', async () => {
    findUnique.mockResolvedValue({ ...owner, shop: null });
    await expect(errorCode(run(req(), ShopPermission.MANAGE_CATALOG))).resolves.toBe(
      ErrorCode.SHOP_NOT_SET_UP,
    );
  });

  it('refuses end users, admins and blocked accounts', async () => {
    findUnique.mockResolvedValueOnce({ role: 'user', status: 'active', shop: null, staffOf: null });
    await expect(errorCode(run(req(), ShopPermission.HANDLE_ORDERS))).resolves.toBe(
      ErrorCode.FORBIDDEN,
    );
    findUnique.mockResolvedValueOnce({
      role: 'super_admin',
      status: 'active',
      shop: null,
      staffOf: null,
    });
    await expect(errorCode(run(req(), ShopPermission.HANDLE_ORDERS))).resolves.toBe(
      ErrorCode.FORBIDDEN,
    );
    findUnique.mockResolvedValueOnce({ ...owner, status: 'blocked' });
    await expect(errorCode(run(req(), ShopPermission.HANDLE_ORDERS))).resolves.toBe(
      ErrorCode.ACCOUNT_BLOCKED,
    );
  });
});
