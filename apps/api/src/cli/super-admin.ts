import { ADMIN_PASSWORD_MIN_LENGTH, isAdminRole } from '@adsapp/shared';
import * as argon2 from 'argon2';
import { logActivity } from '../common/activity-log/activity-log';
import type { PrismaClient } from '../generated/prisma/client';

export interface SuperAdminInput {
  email: string;
  password: string;
  name?: string;
  /** Hand over: block the current super admin and make this account the super admin. */
  replace: boolean;
}

export type SuperAdminOutcome = 'created' | 'password_reset' | 'replaced';

export class SuperAdminError extends Error {}

/**
 * The only way to create the super admin (A-02): there is exactly one, and the
 * admin panel can never create, edit or disable it. This script can
 *  - create it (no super admin yet),
 *  - reset its password (same email), or
 *  - replace it (`replace`): the old one is blocked and logged out, and this
 *    email becomes the super admin.
 * Every run writes an activity-log entry with no actor ("server script").
 */
export async function upsertSuperAdmin(
  prisma: PrismaClient,
  input: SuperAdminInput,
): Promise<{ outcome: SuperAdminOutcome; userId: string }> {
  if (input.password.length < ADMIN_PASSWORD_MIN_LENGTH) {
    throw new SuperAdminError(
      `the password needs at least ${ADMIN_PASSWORD_MIN_LENGTH} characters`,
    );
  }
  const passwordHash = await argon2.hash(input.password);

  return prisma.$transaction(async (tx) => {
    const now = new Date();
    const current = await tx.user.findFirst({
      where: { role: 'super_admin', status: 'active' },
      select: { id: true, email: true },
    });
    const target = await tx.user.findUnique({
      where: { email: input.email },
      select: { id: true, role: true },
    });
    if (target && !isAdminRole(target.role)) {
      throw new SuperAdminError(
        `${input.email} belongs to a ${target.role} account; use a separate email for the super admin`,
      );
    }

    const isSame = current !== null && current.id === target?.id;
    if (current && !isSame && !input.replace) {
      throw new SuperAdminError(
        `a super admin already exists (${current.email}). There can be only one: ` +
          'run again with ADMIN_REPLACE=yes to hand over, or use that email to reset its password',
      );
    }

    if (current && !isSame) {
      await tx.user.update({ where: { id: current.id }, data: { status: 'blocked' } });
      await tx.session.updateMany({
        where: { userId: current.id, revokedAt: null },
        data: { revokedAt: now },
      });
      await logActivity(tx, {
        actorId: null,
        action: 'admin.super_admin.replaced',
        targetType: 'user',
        targetId: current.id,
        before: { role: 'super_admin', status: 'active' },
        after: { status: 'blocked', replacedBy: input.email },
      });
    }

    const credential = {
      passwordHash,
      passwordChangedAt: now,
      failedAttempts: 0,
      lockedUntil: null,
      createdById: null,
    };
    const user = target
      ? await tx.user.update({
          where: { id: target.id },
          data: {
            role: 'super_admin',
            status: 'active',
            emailVerifiedAt: now,
            ...(input.name && { name: input.name }),
            adminCredential: { upsert: { create: credential, update: credential } },
          },
          select: { id: true },
        })
      : await tx.user.create({
          data: {
            email: input.email,
            emailVerifiedAt: now,
            name: input.name ?? null,
            role: 'super_admin',
            adminCredential: { create: credential },
          },
          select: { id: true },
        });

    // A new password ends any existing sessions of this account.
    await tx.session.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: now },
    });

    const outcome: SuperAdminOutcome = isSame ? 'password_reset' : current ? 'replaced' : 'created';
    await logActivity(tx, {
      actorId: null,
      action: `admin.super_admin.${outcome}`,
      targetType: 'user',
      targetId: user.id,
      before: target ? { role: target.role } : undefined,
      after: { role: 'super_admin', email: input.email },
    });
    return { outcome, userId: user.id };
  });
}
