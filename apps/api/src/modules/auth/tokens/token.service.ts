import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode, isAdminRole, type UserRole } from '@adsapp/shared';
import { AppError } from '../../../common/errors/app-error';
import type { ClientInfo } from '../../../common/http/client-info';
import { type Env } from '../../../config/env.schema';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { REFRESH_REUSE_GRACE_MS } from '../auth.constants';

/** Claims in the access token. */
export interface AccessClaims {
  sub: string;
  role: UserRole;
  /** Session family: one per login, shared by every rotated refresh token. */
  sid: string;
}

/**
 * Which app the session belongs to; decides the refresh lifetime and cookie.
 * Staff logins (S-18) have their own, so a staff login and the same person's
 * customer account can be open in one browser.
 */
export type SessionKind = 'user' | 'staff' | 'admin';

export interface IssuedTokens {
  accessToken: string;
  /** Seconds. */
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
  userId: string;
}

interface SessionOwner {
  id: string;
  role: UserRole;
}

const sessionExpired = () =>
  new AppError(
    ErrorCode.SESSION_EXPIRED,
    'Your session has ended. Please log in again.',
    HttpStatus.UNAUTHORIZED,
  );

/**
 * Access tokens are short-lived JWTs. Refresh tokens are random strings stored
 * as an HMAC in `sessions`; each use revokes the row and creates a successor in
 * the same family. Presenting an already-rotated token (outside a short grace
 * window) is treated as theft and revokes the whole family.
 */
@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);
  private readonly accessTtl: number;
  private readonly refreshTtl: Record<SessionKind, number>;
  private readonly refreshSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    config: ConfigService<Env, true>,
  ) {
    this.accessTtl = config.get('JWT_ACCESS_TTL', { infer: true });
    this.refreshTtl = {
      user: config.get('JWT_REFRESH_TTL', { infer: true }),
      staff: config.get('JWT_REFRESH_TTL', { infer: true }),
      admin: config.get('ADMIN_IDLE_TIMEOUT', { infer: true }),
    };
    this.refreshSecret = config.get('JWT_REFRESH_SECRET', { infer: true });
  }

  /** Starts a new session family (a login). */
  async issue(user: SessionOwner, client: ClientInfo): Promise<IssuedTokens> {
    return this.createSession(user, randomUUID(), client);
  }

  /**
   * Exchanges a refresh token for a new pair. `kind` is the cookie it came
   * from: admin cookies only work for admin roles, staff cookies for staff,
   * and the user cookie for end users and owners.
   */
  async rotate(refreshToken: string, kind: SessionKind, client: ClientInfo): Promise<IssuedTokens> {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: this.hash(refreshToken) },
      include: { user: { select: { id: true, role: true, status: true } } },
    });
    if (!session || kindOf(session.user.role) !== kind) throw sessionExpired();

    const now = new Date();
    if (session.revokedAt) {
      const withinGrace =
        session.replacedById !== null &&
        now.getTime() - session.revokedAt.getTime() < REFRESH_REUSE_GRACE_MS;
      if (!withinGrace) {
        await this.revokeFamily(session.familyId);
        this.logger.warn(
          `Refresh token reuse: revoked session family ${session.familyId} of user ${session.userId}`,
        );
        throw sessionExpired();
      }
    } else if (session.expiresAt <= now) {
      throw sessionExpired();
    }

    if (session.user.status !== 'active') {
      await this.revokeFamily(session.familyId);
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is blocked.',
        HttpStatus.FORBIDDEN,
      );
    }

    const next = await this.createSession(session.user, session.familyId, client);
    // Conditional: if another request rotated it first, keep that revocation time.
    await this.prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { revokedAt: now, replacedById: next.sessionId },
    });
    return next;
  }

  /** Logout: revokes every token of the session family. Unknown tokens are ignored. */
  async revoke(refreshToken: string): Promise<void> {
    const session = await this.prisma.session.findUnique({
      where: { tokenHash: this.hash(refreshToken) },
      select: { familyId: true },
    });
    if (session) await this.revokeFamily(session.familyId);
  }

  /** Revokes all sessions of a user (block, delete, role change). */
  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    return this.jwt.verifyAsync<AccessClaims>(token);
  }

  private async createSession(
    user: SessionOwner,
    familyId: string,
    client: ClientInfo,
  ): Promise<IssuedTokens & { sessionId: string }> {
    const refreshToken = randomBytes(32).toString('base64url');
    const refreshExpiresAt = new Date(Date.now() + this.refreshTtl[kindOf(user.role)] * 1000);

    const session = await this.prisma.session.create({
      data: {
        userId: user.id,
        familyId,
        tokenHash: this.hash(refreshToken),
        expiresAt: refreshExpiresAt,
        ip: client.ip,
        userAgent: client.userAgent,
      },
      select: { id: true },
    });

    const claims: AccessClaims = { sub: user.id, role: user.role, sid: familyId };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: this.accessTtl });
    return {
      accessToken,
      expiresIn: this.accessTtl,
      refreshToken,
      refreshExpiresAt,
      userId: user.id,
      sessionId: session.id,
    };
  }

  private async revokeFamily(familyId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private hash(token: string): string {
    return createHmac('sha256', this.refreshSecret).update(token).digest('hex');
  }
}

export function kindOf(role: UserRole): SessionKind {
  if (isAdminRole(role)) return 'admin';
  return role === 'staff' ? 'staff' : 'user';
}
