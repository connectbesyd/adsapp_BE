import type { UserRole } from '@adsapp/shared';
import type Redis from 'ioredis';

/**
 * RolesGuard's check of the caller's role and status, cached for a minute in
 * the cache Valkey (audit LIM-16: one DB query fewer on most requests). Only
 * active customer, owner and staff accounts are cached; admins and anything
 * not active are always read from the database. The token's role is part of
 * the key, so new tokens after a role change (a customer becoming a shop
 * owner) never read the old value. `forgetRole` runs whenever a user's
 * sessions are revoked (block, deletion, staff removal: TokenService
 * .revokeAllForUser), so those take effect at once, not a minute later.
 */
export const ROLE_CACHE_SECONDS = 60;
export const CACHED_ROLES: readonly UserRole[] = ['user', 'owner', 'staff'];

export const roleKey = (userId: string, tokenRole: UserRole) => `auth:role:${userId}:${tokenRole}`;

export async function forgetRole(cache: Redis, userId: string): Promise<void> {
  await cache.del(...CACHED_ROLES.map((r) => roleKey(userId, r)));
}
