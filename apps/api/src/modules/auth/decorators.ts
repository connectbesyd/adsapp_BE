import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { ShopPermission, ShopRole, UserRole } from '@adsapp/shared';
import type { Request } from 'express';

/** The logged-in caller, attached to the request by AuthGuard. */
export interface RequestUser {
  id: string;
  /** From the access token; RolesGuard replaces it with the current DB value. */
  role: UserRole;
  /** Session family id. */
  sessionId: string;
}

/** The caller's shop, attached by ShopAccessGuard on @ShopAccess routes. */
export interface ShopAccessContext {
  shopId: string;
  /** owner = shop admin; staff = counter staff (S-18). */
  role: ShopRole;
}

export type AuthedRequest = Request & { user?: RequestUser; shop?: ShopAccessContext };

export const IS_PUBLIC = 'auth:public';
export const IS_OPTIONAL_AUTH = 'auth:optional';
export const ROLES = 'auth:roles';
export const SHOP_PERMISSION = 'auth:shop-permission';

/**
 * No login needed (browsing, login endpoints, health).
 * Every route requires a valid access token unless marked otherwise.
 */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Login optional: `@CurrentUser()` is the caller if a valid token was sent, else undefined. */
export const OptionalAuth = () => SetMetadata(IS_OPTIONAL_AUTH, true);

/** Only these roles; checked against the database on every request (A-01). */
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES, roles);

/**
 * Shop dashboard route: the caller must be the owner of a shop, or staff of
 * one, with this permission (see STAFF_PERMISSIONS). Get the shop with
 * @CurrentShop(); never take a shop id from the URL or body.
 */
export const ShopAccess = (permission: ShopPermission) => SetMetadata(SHOP_PERMISSION, permission);

/** The caller's shop on @ShopAccess routes. */
export const CurrentShop = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ShopAccessContext => {
    const shop = ctx.switchToHttp().getRequest<AuthedRequest>().shop;
    if (!shop) throw new Error('@CurrentShop() used on a route without @ShopAccess()');
    return shop;
  },
);

/** Injects the RequestUser (undefined on @OptionalAuth routes for guests). */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestUser | undefined =>
    ctx.switchToHttp().getRequest<AuthedRequest>().user,
);
