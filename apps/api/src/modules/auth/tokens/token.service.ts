import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode, isAdminRole, type UserRole } from '@adsapp/shared';
import { AppError } from '../../../common/errors/app-error';
import type { ClientInfo } from '../../../common/http/client-info';
import { type Env } from '../../../config/env.schema';
import type { Prisma } from '../../../generated/prisma/client';
import type Redis from 'ioredis';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { CACHE_REDIS } from '../../../infra/redis/redis.module';
import { REFRESH_REUSE_GRACE_MS } from '../auth.constants';
import { forgetRole } from '../guards/role-cache';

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

/**
 * A refresh answer. `refreshToken` is null when the token was just rotated by
 * another request (two tabs at once): the caller gets a new access token only
 * and keeps the cookie that request set (audit SEC-11).
 */
export type RotatedTokens = Omit<IssuedTokens, 'refreshToken' | 'refreshExpiresAt'> & {
  refreshToken: string | null;
  refreshExpiresAt: Date | null;
};

interface SessionOwner {
  id: string;
  role: UserRole;
}

type Db = Prisma.TransactionClient | PrismaService;

/** What a refresh decided, inside its transaction; acted on after it. */
type Rotation =
  | { kind: 'rotated'; tokens: IssuedTokens }
  | { kind: 'grace'; user: SessionOwner; familyId: string }
  | { kind: 'reuse' | 'blocked'; familyId: string; userId: string }
  | { kind: 'expired' };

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
 * window) is treated as theft and revokes the whole family. Inside the window
 * it gets an access token only, never a session of its own, so a copied token
 * can't fork the family (SEC-11).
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
    @Optional() @Inject(CACHE_REDIS) private readonly cache?: Redis,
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
    return this.createSession(this.prisma, user, randomUUID(), client);
  }

  /**
   * Exchanges a refresh token for a new pair. `kind` is the cookie it came
   * from: admin cookies only work for admin roles, staff cookies for staff,
   * and the user cookie for end users and owners.
   */
  async rotate(
    refreshToken: string,
    kind: SessionKind,
    client: ClientInfo,
  ): Promise<RotatedTokens> {
    const tokenHash = this.hash(refreshToken);
    const now = new Date();
    const rotation = await this.prisma.$transaction(async (tx): Promise<Rotation> => {
      // Lock the row: two refreshes with one token wait for each other, and the
      // second sees the first's rotation (never two successors).
      await tx.$queryRaw`SELECT id FROM sessions WHERE token_hash = ${tokenHash} FOR UPDATE`;
      const session = await tx.session.findUnique({
        where: { tokenHash },
        include: { user: { select: { id: true, role: true, status: true } } },
      });
      if (!session || kindOf(session.user.role) !== kind) return { kind: 'expired' };
      const family = { familyId: session.familyId, userId: session.userId };

      if (session.revokedAt) {
        const withinGrace =
          session.replacedById !== null &&
          now.getTime() - session.revokedAt.getTime() < REFRESH_REUSE_GRACE_MS;
        if (!withinGrace) return { kind: 'reuse', ...family };
        // The family must still be alive (not logged out meanwhile).
        const live = await tx.session.count({
          where: { familyId: session.familyId, revokedAt: null },
        });
        if (live === 0) return { kind: 'expired' };
      } else if (session.expiresAt <= now) {
        return { kind: 'expired' };
      }
      if (session.user.status !== 'active') return { kind: 'blocked', ...family };
      if (session.revokedAt) {
        return { kind: 'grace', user: session.user, familyId: session.familyId };
      }

      const next = await this.createSession(tx, session.user, session.familyId, client);
      await tx.session.update({
        where: { id: session.id },
        data: { revokedAt: now, replacedById: next.sessionId },
      });
      return { kind: 'rotated', tokens: next };
    });

    switch (rotation.kind) {
      case 'rotated':
        return rotation.tokens;
      case 'grace':
        return { ...(await this.accessFor(rotation.user, rotation.familyId)), ...NO_REFRESH };
      case 'reuse':
        await this.revokeFamily(rotation.familyId);
        this.logger.warn(
          `Refresh token reuse: revoked session family ${rotation.familyId} of user ${rotation.userId}`,
        );
        throw sessionExpired();
      case 'blocked':
        await this.revokeFamily(rotation.familyId);
        throw new AppError(
          ErrorCode.ACCOUNT_BLOCKED,
          'This account is blocked.',
          HttpStatus.FORBIDDEN,
        );
      case 'expired':
        throw sessionExpired();
    }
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
    // The cached role check (LIM-16) must not outlive a block or deletion.
    if (this.cache) {
      await forgetRole(this.cache, userId).catch((e: unknown) =>
        this.logger.warn(`Could not clear the cached role of ${userId}: ${(e as Error).message}`),
      );
    }
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    return this.jwt.verifyAsync<AccessClaims>(token);
  }

  private async createSession(
    db: Db,
    user: SessionOwner,
    familyId: string,
    client: ClientInfo,
  ): Promise<IssuedTokens & { sessionId: string }> {
    const refreshToken = randomBytes(32).toString('base64url');
    const refreshExpiresAt = new Date(Date.now() + this.refreshTtl[kindOf(user.role)] * 1000);

    const session = await db.session.create({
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

    return {
      ...(await this.accessFor(user, familyId)),
      refreshToken,
      refreshExpiresAt,
      sessionId: session.id,
    };
  }

  /** A new access token for a session family. */
  private async accessFor(
    user: SessionOwner,
    familyId: string,
  ): Promise<{ accessToken: string; expiresIn: number; userId: string }> {
    const claims: AccessClaims = { sub: user.id, role: user.role, sid: familyId };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: this.accessTtl });
    return { accessToken, expiresIn: this.accessTtl, userId: user.id };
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

const NO_REFRESH = { refreshToken: null, refreshExpiresAt: null } as const;

export function kindOf(role: UserRole): SessionKind {
  if (isAdminRole(role)) return 'admin';
  return role === 'staff' ? 'staff' : 'user';
}
