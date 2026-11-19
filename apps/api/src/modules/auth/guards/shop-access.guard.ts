import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode, type ShopPermission, shopRoleCan } from '@adsapp/shared';
import { AppError } from '../../../common/errors/app-error';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { type AuthedRequest, type ShopAccessContext, SHOP_PERMISSION } from '../decorators';

/**
 * Global guard, runs after AuthGuard and RolesGuard. On routes with
 * @ShopAccess(permission) it finds the caller's shop (the owner's own shop,
 * or the shop a staff member belongs to), checks the permission, and attaches
 * it as `req.shop` / @CurrentShop().
 *
 * The shop always comes from the caller, never from the URL or body, so one
 * shop can't reach another shop's data. Role, status and staff membership are
 * read from the database on every request, so removing or disabling a staff
 * member takes effect immediately.
 */
@Injectable()
export class ShopAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const permission = this.reflector.getAllAndOverride<ShopPermission | undefined>(
      SHOP_PERMISSION,
      [context.getHandler(), context.getClass()],
    );
    if (!permission) return true;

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
      select: {
        role: true,
        status: true,
        shop: { select: { id: true } },
        staffOf: { select: { shopId: true, disabledAt: true } },
      },
    });
    if (!user || user.status !== 'active') {
      throw new AppError(
        ErrorCode.ACCOUNT_BLOCKED,
        'This account is blocked.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (user.role === 'staff' && user.staffOf?.disabledAt) {
      throw new AppError(
        ErrorCode.STAFF_DISABLED,
        "Your staff login is paused because the shop's plan doesn't include staff. Ask the shop owner to upgrade.",
        HttpStatus.FORBIDDEN,
      );
    }

    const access = resolveShop(user);
    if (!access) {
      if (user.role === 'owner') {
        throw new AppError(
          ErrorCode.SHOP_NOT_SET_UP,
          'Set up your shop first.',
          HttpStatus.NOT_FOUND,
        );
      }
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'This is only for shop accounts.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (!shopRoleCan(access.role, permission)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the shop owner can do this.',
        HttpStatus.FORBIDDEN,
      );
    }

    req.user.role = user.role;
    req.shop = access;
    return true;
  }
}

function resolveShop(user: {
  role: string;
  shop: { id: string } | null;
  staffOf: { shopId: string } | null;
}): ShopAccessContext | null {
  if (user.role === 'owner' && user.shop) return { shopId: user.shop.id, role: 'owner' };
  if (user.role === 'staff' && user.staffOf) return { shopId: user.staffOf.shopId, role: 'staff' };
  return null;
}
