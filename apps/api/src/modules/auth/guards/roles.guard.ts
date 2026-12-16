import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, type UserRole } from '@adsapp/shared';
import type Redis from 'ioredis';
import { AppError } from '../../../common/errors/app-error';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { CACHE_REDIS } from '../../../infra/redis/redis.module';
import { type AuthedRequest, ROLES } from '../decorators';
import { CACHED_ROLES, ROLE_CACHE_SECONDS, roleKey } from './role-cache';

type RoleRow = { role: UserRole; status: string };

/**
 * Global guard, runs after AuthGuard. On routes with @Roles(...) it re-reads
 * the caller's role and status from the database, so a role change or block
 * takes effect without waiting for the access token to expire. For active
 * customers, owners and staff the answer is cached for a minute (LIM-16,
 * `role-cache.ts`); revoking a user's sessions clears it at once.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  private readonly logger = new Logger(RolesGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    @Optional() @Inject(CACHE_REDIS) private readonly cache?: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const roles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles?.length) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if (!req.user) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Please log in to continue.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const user = await this.lookup(req.user.id, req.user.role);
    if (!user || user.status !== 'active') {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is blocked.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (!roles.includes(user.role)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        "You don't have access to this.",
        HttpStatus.FORBIDDEN,
      );
    }
    req.user.role = user.role;
    return true;
  }

  private async lookup(userId: string, tokenRole: UserRole): Promise<RoleRow | null> {
    const cache = CACHED_ROLES.includes(tokenRole) ? this.cache : undefined;
    const key = roleKey(userId, tokenRole);
    if (cache) {
      const hit = await cache.get(key).catch(() => null);
      if (hit) return { role: hit as UserRole, status: 'active' };
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, status: true },
    });
    if (cache && user?.status === 'active' && CACHED_ROLES.includes(user.role)) {
      await cache
        .set(key, user.role, 'EX', ROLE_CACHE_SECONDS)
        .catch((e: unknown) =>
          this.logger.warn(`Role cache write failed: ${(e as Error).message}`),
        );
    }
    return user;
  }
}
