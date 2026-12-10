import { z } from 'zod';
import { emailSchema } from './auth.js';

/**
 * Admin accounts (A-02). Super admin (one, server script only) → admin →
 * manager → support; each role invites and manages only the roles below it
 * (`canManageAdminRole`). New admins set their own password from an emailed link.
 */

export const ADMIN_PASSWORD_MIN_LENGTH = 12;

/** Roles that can be given from the admin panel (never super_admin). */
const assignableRole = z.enum(['admin', 'manager', 'support']);

export const inviteAdminSchema = z.object({
  email: emailSchema,
  name: z.string().trim().min(1).max(80),
  role: assignableRole,
});
export type InviteAdminInput = z.input<typeof inviteAdminSchema>;

export const updateAdminSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    role: assignableRole.optional(),
  })
  .refine((u) => u.name !== undefined || u.role !== undefined, {
    message: 'Change the name or the role',
  });
export type UpdateAdminInput = z.input<typeof updateAdminSchema>;

/** Body of the public "set your password" page opened from the emailed link. */
export const adminSetPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(ADMIN_PASSWORD_MIN_LENGTH).max(256),
});
export type AdminSetPasswordInput = z.input<typeof adminSetPasswordSchema>;

export const adminAccountSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: z.enum(['super_admin', 'admin', 'manager', 'support']),
  /** invited = the setup link hasn't been used yet; disabled = can't log in. */
  status: z.enum(['invited', 'active', 'disabled']),
  createdBy: z
    .object({ id: z.string(), name: z.string().nullable(), email: z.string() })
    .nullable(),
  lastLoginAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type AdminAccount = z.infer<typeof adminAccountSchema>;

export const adminAccountListSchema = z.object({
  /** Accounts the caller can manage (roles below their own). */
  accounts: z.array(adminAccountSchema),
  /** Roles the caller can give when inviting or editing. */
  assignableRoles: z.array(assignableRole),
});
export type AdminAccountList = z.infer<typeof adminAccountListSchema>;

export const adminInviteResultSchema = z.object({
  account: adminAccountSchema,
  /** False if the email could not be sent: use "resend link". */
  emailSent: z.boolean(),
});
export type AdminInviteResult = z.infer<typeof adminInviteResultSchema>;

export const setupLinkSentSchema = z.object({ emailSent: z.boolean() });
export type SetupLinkSent = z.infer<typeof setupLinkSentSchema>;
