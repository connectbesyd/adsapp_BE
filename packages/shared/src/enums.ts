/**
 * Enums shared by the API and the frontends.
 * Domain enums (shop status, order status, …) are added with their modules.
 */

/** Queue names used by the API (producer) and the worker (consumer). */
export const QueueName = {
  DEFAULT: 'default',
  /** Shop lifecycle jobs, e.g. `shop.go-live` 1 hour after publishing. */
  SHOPS: 'shops',
  /** Follower fan-out (S-10) and browser push (FCM). */
  NOTIFICATIONS: 'notifications',
  /** Event buffer flush (every 10 s) and the monthly event tables. */
  ANALYTICS: 'analytics',
  /** The 15-minute insights rollup (S-14, S-15), apart so it never holds up the flush (LIM-7). */
  ROLLUP: 'rollup',
  /** Plan expiry after a lapsed renewal (S-04). */
  BILLING: 'billing',
  /** Housekeeping: activity log kept 1 year, expired sessions. */
  MAINTENANCE: 'maintenance',
  /** Appointments: expire unanswered bookings, the 7 AM day alert. */
  APPOINTMENTS: 'appointments',
  /** Creator points and spike alerts, screenshot clean-up, the daily video re-check. */
  CREATORS: 'creators',
  /** WhatsApp order alerts to shops (S-25): send with retries. */
  WHATSAPP: 'whatsapp',
  /** Uploaded images: check, strip, WebP sizes (on confirm); the daily sweep of unused files. */
  MEDIA: 'media',
} as const;

export type QueueName = (typeof QueueName)[keyof typeof QueueName];

/** Account roles. Values match the `user_role` database enum. */
export const UserRole = {
  USER: 'user',
  OWNER: 'owner',
  STAFF: 'staff',
  /** Exactly one; created only by the server script (`pnpm admin:create`). */
  SUPER_ADMIN: 'super_admin',
  /** Level 2: runs the team when the super admin is away; creates managers and support. */
  ADMIN: 'admin',
  MANAGER: 'manager',
  SUPPORT: 'support',
} as const;

export type UserRole = (typeof UserRole)[keyof typeof UserRole];

export type AdminRole = 'super_admin' | 'admin' | 'manager' | 'support';

/** Admin roles the admin panel can give (the super admin comes only from the server script). */
export type AssignableAdminRole = Exclude<AdminRole, 'super_admin'>;

/** Roles that sign in through the admin panel (A-01), highest first. */
export const ADMIN_ROLES: readonly UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.SUPPORT,
];

export function isAdminRole(role: UserRole): role is AdminRole {
  return ADMIN_ROLES.includes(role);
}

/** Admin hierarchy (A-02): a role manages only the roles below it. */
export const ADMIN_ROLE_LEVEL: Readonly<Record<AdminRole, number>> = {
  super_admin: 4,
  admin: 3,
  manager: 2,
  support: 1,
};

/**
 * Whether `actor` may create, edit, disable or reset `target`: only roles
 * strictly below its own, and never the super admin (server script only).
 * So nobody can act on themselves, their peers or anyone above them.
 */
export function canManageAdminRole(actor: UserRole, target: UserRole): boolean {
  if (!isAdminRole(actor) || !isAdminRole(target) || target === UserRole.SUPER_ADMIN) return false;
  return ADMIN_ROLE_LEVEL[actor] > ADMIN_ROLE_LEVEL[target];
}

/** Roles `actor` may give to the accounts it creates (super admin → admin, manager, support; …). */
export function assignableAdminRoles(actor: UserRole): AssignableAdminRole[] {
  return (['admin', 'manager', 'support'] as const).filter((r) => canManageAdminRole(actor, r));
}

/**
 * What can be done inside a shop's dashboard. The owner (the shop admin) has
 * every permission; staff (S-18) only those in STAFF_PERMISSIONS.
 */
export const ShopPermission = {
  /** See the shop's details and status card (dashboard home). */
  VIEW_SHOP: 'shop.view',
  /** Shop details, photos, location, timings, order settings, publish. */
  MANAGE_PROFILE: 'shop.profile',
  /** Offer items, offers and coupons. */
  MANAGE_CATALOG: 'shop.catalog',
  HANDLE_ORDERS: 'shop.orders',
  /** The token board: sessions, approvals, walk-ins, closing a day. */
  HANDLE_APPOINTMENTS: 'shop.appointments',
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
  ShopPermission.VIEW_SHOP,
  ShopPermission.MANAGE_CATALOG,
  ShopPermission.HANDLE_ORDERS,
  ShopPermission.REDEEM_COUPONS,
  ShopPermission.HANDLE_APPOINTMENTS,
];

/**
 * Shop lifecycle (CLAUDE.md rule 3). Values match the `shop_status` database enum.
 * Only `live` shops are visible to end users.
 */
export const ShopStatus = {
  SETTING_UP: 'setting_up',
  GOING_LIVE: 'going_live',
  LIVE: 'live',
  PAUSED: 'paused',
  SUSPENDED: 'suspended',
} as const;

export type ShopStatus = (typeof ShopStatus)[keyof typeof ShopStatus];

export function shopRoleCan(role: ShopRole, permission: ShopPermission): boolean {
  return role === 'owner' || STAFF_PERMISSIONS.includes(permission);
}
