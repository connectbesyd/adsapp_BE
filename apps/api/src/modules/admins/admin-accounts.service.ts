import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AdminAccount,
  type AdminAccountList,
  type AdminInviteResult,
  ADMIN_ROLE_LEVEL,
  ADMIN_ROLES,
  assignableAdminRoles,
  canManageAdminRole,
  ErrorCode,
  type inviteAdminSchema,
  isAdminRole,
  type SetupLinkSent,
  type updateAdminSchema,
  type UserRole,
} from '@adsapp/shared';
import * as argon2 from 'argon2';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { isUniqueViolation } from '../../common/errors/prisma-errors';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { RequestUser } from '../auth/decorators';
import { TokenService } from '../auth/tokens/token.service';
import { type AdminAccountRow, adminAccountSelect, toAdminAccount } from './admin-account.mapper';
import { AdminSetupLinkService } from './admin-setup-link.service';

type Invite = z.output<typeof inviteAdminSchema>;
type Update = z.output<typeof updateAdminSchema>;

/** Invites per inviting admin per hour. */
const INVITE_LIMIT = { limit: 30, windowSeconds: 3600 };

const roleNotAllowed = (message: string) =>
  new AppError(ErrorCode.ROLE_NOT_ALLOWED, message, HttpStatus.FORBIDDEN);

const alreadyAdmin = () =>
  new AppError(
    ErrorCode.ALREADY_REGISTERED,
    'This email already has an admin account.',
    HttpStatus.CONFLICT,
    { field: 'email' },
  );

/**
 * Admin accounts (A-02). Hierarchy: super admin (one, server script only) →
 * admin → manager → support. Each role invites, edits, disables and resets
 * only the roles below it (`canManageAdminRole`), so nobody acts on
 * themselves, their peers or anyone above them. Every change is logged.
 */
@Injectable()
export class AdminAccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly links: AdminSetupLinkService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /** The accounts the caller can manage, and the roles it can give. */
  async list(actor: RequestUser): Promise<AdminAccountList> {
    const assignableRoles = assignableAdminRoles(actor.role);
    const rows = await this.prisma.user.findMany({
      where: { role: { in: assignableRoles } },
      orderBy: { createdAt: 'asc' },
      select: adminAccountSelect,
    });
    // Highest role first (the enum's storage order isn't the hierarchy).
    const accounts = rows
      .map(toAdminAccount)
      .sort((a, b) => ADMIN_ROLE_LEVEL[b.role] - ADMIN_ROLE_LEVEL[a.role]);
    return { accounts, assignableRoles };
  }

  /** Creates the account with no password and emails a 48-hour link to set one. */
  async invite(actor: RequestUser, input: Invite, ip: string | null): Promise<AdminInviteResult> {
    this.assertCanGive(actor.role, input.role);
    await this.rateLimit.consume(
      `admin-invite:${actor.id}`,
      INVITE_LIMIT.limit,
      INVITE_LIMIT.windowSeconds,
      'Too many invites. Please try again later.',
    );

    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { role: true },
    });
    if (existing) {
      if (isAdminRole(existing.role)) throw alreadyAdmin();
      throw new AppError(
        ErrorCode.EMAIL_IN_USE,
        'This email belongs to a customer or shop account. Use a separate work email.',
        HttpStatus.CONFLICT,
        { field: 'email' },
      );
    }

    let row: AdminAccountRow;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email: input.email,
            name: input.name,
            role: input.role,
            adminCredential: { create: { createdById: actor.id } },
          },
          select: adminAccountSelect,
        });
        await logActivity(tx, {
          actorId: actor.id,
          action: 'admin.invite',
          targetType: 'user',
          targetId: created.id,
          after: { email: input.email, name: input.name, role: input.role },
          ip,
        });
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw alreadyAdmin();
      throw error;
    }

    const emailSent = await this.links.send(
      { id: row.id, email: input.email, name: row.name },
      'invite',
    );
    return { account: toAdminAccount(row), emailSent };
  }

  async update(
    actor: RequestUser,
    id: string,
    input: Update,
    ip: string | null,
  ): Promise<AdminAccount> {
    const target = await this.loadManageable(actor, id);
    if (input.role) this.assertCanGive(actor.role, input.role);

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { ...(input.name && { name: input.name }), ...(input.role && { role: input.role }) },
        select: adminAccountSelect,
      });
      await logActivity(tx, {
        actorId: actor.id,
        action: 'admin.update',
        targetType: 'user',
        targetId: id,
        before: { name: target.name, role: target.role },
        after: { name: updated.name, role: updated.role },
        ip,
      });
      return updated;
    });
    return toAdminAccount(row);
  }

  /** Disabling ends the admin's sessions and cancels any open setup link. */
  async setEnabled(
    actor: RequestUser,
    id: string,
    enabled: boolean,
    ip: string | null,
  ): Promise<AdminAccount> {
    const target = await this.loadManageable(actor, id);
    const status = enabled ? 'active' : 'blocked';
    if (target.status === status) return toAdminAccount(target);

    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { status },
        select: adminAccountSelect,
      });
      await logActivity(tx, {
        actorId: actor.id,
        action: enabled ? 'admin.enable' : 'admin.disable',
        targetType: 'user',
        targetId: id,
        before: { status: target.status },
        after: { status },
        ip,
      });
      return updated;
    });
    if (!enabled) {
      await this.tokens.revokeAllForUser(id);
      await this.links.revoke(id);
    }
    return toAdminAccount(row);
  }

  /** Resends the invite (no password yet) or sends a password-reset link. */
  async sendSetupLink(actor: RequestUser, id: string, ip: string | null): Promise<SetupLinkSent> {
    const target = await this.loadManageable(actor, id);
    if (target.status !== 'active') {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is disabled. Enable it first.',
        HttpStatus.CONFLICT,
      );
    }
    const purpose = target.adminCredential?.passwordHash ? 'reset' : 'invite';
    await logActivity(this.prisma, {
      actorId: actor.id,
      action: purpose === 'invite' ? 'admin.invite_resent' : 'admin.password_reset_sent',
      targetType: 'user',
      targetId: id,
      ip,
    });
    const emailSent = await this.links.send(
      { id, email: target.email ?? '', name: target.name },
      purpose,
    );
    return { emailSent };
  }

  /** The public "set your password" step: uses the emailed link once. */
  async setPassword(token: string, password: string, ip: string | null): Promise<void> {
    const link = await this.links.consume(token);
    const invalid = () =>
      new AppError(
        ErrorCode.SETUP_LINK_INVALID,
        'This link has expired or was already used. Ask for a new one.',
        HttpStatus.BAD_REQUEST,
      );
    if (!link) throw invalid();

    const user = await this.prisma.user.findUnique({
      where: { id: link.userId },
      select: { role: true, status: true, emailVerifiedAt: true },
    });
    if (!user || user.status !== 'active' || !isAdminRole(user.role)) throw invalid();

    const passwordHash = await argon2.hash(password);
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.adminCredential.update({
        where: { userId: link.userId },
        data: { passwordHash, passwordChangedAt: now, failedAttempts: 0, lockedUntil: null },
      });
      // Opening the emailed link proves the address works.
      if (!user.emailVerifiedAt) {
        await tx.user.update({ where: { id: link.userId }, data: { emailVerifiedAt: now } });
      }
      await logActivity(tx, {
        actorId: link.userId,
        action: link.purpose === 'invite' ? 'admin.invite_accepted' : 'admin.password_reset',
        targetType: 'user',
        targetId: link.userId,
        ip,
      });
    });
    // A new password ends every existing session of this admin.
    await this.tokens.revokeAllForUser(link.userId);
  }

  /** An admin account below the caller's role, else NOT_FOUND / ROLE_NOT_ALLOWED. */
  private async loadManageable(actor: RequestUser, id: string): Promise<AdminAccountRow> {
    const target = await this.prisma.user.findFirst({
      where: { id, role: { in: [...ADMIN_ROLES] } },
      select: adminAccountSelect,
    });
    if (!target) {
      throw new AppError(ErrorCode.NOT_FOUND, 'Admin account not found.', HttpStatus.NOT_FOUND);
    }
    if (target.id === actor.id) throw roleNotAllowed("You can't change your own account here.");
    if (!canManageAdminRole(actor.role, target.role)) {
      throw roleNotAllowed('You can only manage accounts below your own role.');
    }
    return target;
  }

  private assertCanGive(actorRole: UserRole, role: UserRole): void {
    if (!canManageAdminRole(actorRole, role)) {
      throw roleNotAllowed('You can only give roles below your own.');
    }
  }
}
