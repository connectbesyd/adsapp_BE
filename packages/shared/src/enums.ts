/**
 * Enums shared by the API and the frontends.
 * Domain enums (shop status, order status, …) are added with their modules.
 */

/** Queue names used by the API (producer) and the worker (consumer). */
export const QueueName = {
  DEFAULT: 'default',
} as const;

export type QueueName = (typeof QueueName)[keyof typeof QueueName];

/** Account roles. Values match the `user_role` database enum. */
export const UserRole = {
  USER: 'user',
  OWNER: 'owner',
  STAFF: 'staff',
  SUPER_ADMIN: 'super_admin',
  MANAGER: 'manager',
  SUPPORT: 'support',
} as const;

export type UserRole = (typeof UserRole)[keyof typeof UserRole];

/** Roles that sign in through the admin panel (A-01). */
export const ADMIN_ROLES: readonly UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
];

export function isAdminRole(role: UserRole): boolean {
  return ADMIN_ROLES.includes(role);
}

/**
 * What can be done inside a shop's dashboard. The owner (the shop admin) has
 * every permission; staff (S-18) only those in STAFF_PERMISSIONS.
 */
export const ShopPermission = {
  /** Shop details, photos, location, timings, order settings, publish/pause. */
  MANAGE_PROFILE: 'shop.profile',
  /** Offer items, offers and coupons. */
  MANAGE_CATALOG: 'shop.catalog',
  HANDLE_ORDERS: 'shop.orders',
  REDEEM_COUPONS: 'shop.redeem',
  VIEW_INSIGHTS: 'shop.insights',
  /** Plan, subscription, Delivery add-on, payments and invoices. */
  MANAGE_BILLING: 'shop.billing',
  /** Add and remove staff logins. */
  MANAGE_STAFF: 'shop.staff',
} as const;

export type ShopPermission = (typeof ShopPermission)[keyof typeof ShopPermission];

export type ShopRole = 'owner' | 'staff';

export const STAFF_PERMISSIONS: readonly ShopPermission[] = [
  ShopPermission.MANAGE_CATALOG,
  ShopPermission.HANDLE_ORDERS,
  ShopPermission.REDEEM_COUPONS,
];

export function shopRoleCan(role: ShopRole, permission: ShopPermission): boolean {
  return role === 'owner' || STAFF_PERMISSIONS.includes(permission);
}
