import type { AdminAccount } from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';

export const adminAccountSelect = {
  id: true,
  email: true,
  name: true,
  role: true,
  status: true,
  lastLoginAt: true,
  createdAt: true,
  adminCredential: {
    select: {
      passwordHash: true,
      createdBy: { select: { id: true, name: true, email: true } },
    },
  },
} satisfies Prisma.UserSelect;

export type AdminAccountRow = Prisma.UserGetPayload<{ select: typeof adminAccountSelect }>;

export function toAdminAccount(row: AdminAccountRow): AdminAccount {
  const status =
    row.status !== 'active' ? 'disabled' : row.adminCredential?.passwordHash ? 'active' : 'invited';
  const createdBy = row.adminCredential?.createdBy;
  return {
    id: row.id,
    email: row.email ?? '',
    name: row.name,
    role: row.role as AdminAccount['role'],
    status,
    createdBy: createdBy ? { ...createdBy, email: createdBy.email ?? '' } : null,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
