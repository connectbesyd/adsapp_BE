import { Injectable } from '@nestjs/common';
import { type AuthResult, ErrorCode } from '@adsapp/shared';
import type { Request, Response } from 'express';
import { AppError } from '../../common/errors/app-error';
import { clientInfo } from '../../common/http/client-info';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { authUserSelect, type LoginOutcome, toAuthResult, toLoginOutcome } from './auth-result';
import { AuthCookies } from './tokens/auth-cookies';
import { type SessionKind, TokenService } from './tokens/token.service';

/** Cookie handling shared by the user, owner and admin auth controllers. */
@Injectable()
export class AuthSessionService {
  constructor(
    private readonly tokens: TokenService,
    private readonly cookies: AuthCookies,
    private readonly prisma: PrismaService,
  ) {}

  /** Sets the refresh cookie and returns the response body. */
  complete(res: Response, kind: SessionKind, outcome: LoginOutcome): AuthResult {
    this.cookies.set(res, kind, outcome.refreshToken, outcome.refreshExpiresAt);
    return outcome.result;
  }

  async refresh(req: Request, res: Response, kind: SessionKind): Promise<AuthResult> {
    const token = this.cookies.read(req, kind);
    try {
      if (!token) {
        throw new AppError(ErrorCode.SESSION_EXPIRED, 'Please log in.', 401);
      }
      const tokens = await this.tokens.rotate(token, kind, clientInfo(req));
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: tokens.userId },
        select: authUserSelect,
      });
      const { refreshToken, refreshExpiresAt } = tokens;
      if (refreshToken === null || refreshExpiresAt === null) {
        // Another request just rotated this token and set the new cookie:
        // answer with an access token only and leave the cookie alone (SEC-11).
        return toAuthResult(user, tokens, false);
      }
      const issued = { ...tokens, refreshToken, refreshExpiresAt };
      return this.complete(res, kind, toLoginOutcome(user, issued, false));
    } catch (error) {
      if (error instanceof AppError) this.cookies.clear(res, kind);
      throw error;
    }
  }

  async logout(req: Request, res: Response, kind: SessionKind): Promise<void> {
    const token = this.cookies.read(req, kind);
    if (token) await this.tokens.revoke(token);
    this.cookies.clear(res, kind);
  }
}
