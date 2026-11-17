import { type CanActivate, type ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '@adsapp/shared';
import { TokenExpiredError } from '@nestjs/jwt';
import { AppError } from '../../../common/errors/app-error';
import { type AuthedRequest, IS_OPTIONAL_AUTH, IS_PUBLIC } from '../decorators';
import { TokenService } from '../tokens/token.service';

/**
 * Global guard. Reads `Authorization: Bearer <access token>` and attaches
 * `req.user`. Routes require login unless marked @Public() or @OptionalAuth().
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const optional = this.reflector.getAllAndOverride<boolean>(IS_OPTIONAL_AUTH, targets) ?? false;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const token = bearerToken(req.headers.authorization);
    if (!token) {
      if (optional) return true;
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Please log in to continue.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    try {
      const claims = await this.tokens.verifyAccess(token);
      req.user = { id: claims.sub, role: claims.role, sessionId: claims.sid };
      return true;
    } catch (error) {
      // An expired token on an optional route is still an error, so the client
      // refreshes instead of silently browsing as a guest.
      if (error instanceof TokenExpiredError) {
        throw new AppError(
          ErrorCode.TOKEN_EXPIRED,
          'Access token expired.',
          HttpStatus.UNAUTHORIZED,
        );
      }
      throw new AppError(ErrorCode.UNAUTHORIZED, 'Invalid access token.', HttpStatus.UNAUTHORIZED);
    }
  }
}

function bearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}
