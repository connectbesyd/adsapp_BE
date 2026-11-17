import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, type UserRole } from '@adsapp/shared';
import { AppError } from '../../../common/errors/app-error';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { type AuthedRequest, ROLES } from '../decorators';

/**
 * Global guard, runs after AuthGuard. On routes with @Roles(...) it re-reads
 * the caller's role and status from the database, so a role change or block
 * takes effect immediately instead of when the access token expires.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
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

    const user = await this.prisma.user.findUnique({
      where: { id: req.user.id },
      select: { role: true, status: true },
    });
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
}
