import type { AuthResult, AuthUser } from '@adsapp/shared';
import type { IssuedTokens } from './tokens/token.service';

export const authUserSelect = {
  id: true,
  role: true,
  name: true,
  phone: true,
  email: true,
} as const;

/** A login result plus the refresh token, which the controller puts in a cookie. */
export interface LoginOutcome {
  result: AuthResult;
  refreshToken: string;
  refreshExpiresAt: Date;
}

export function toLoginOutcome(
  user: AuthUser,
  tokens: IssuedTokens,
  isNewUser: boolean,
): LoginOutcome {
  return {
    result: toAuthResult(user, tokens, isNewUser),
    refreshToken: tokens.refreshToken,
    refreshExpiresAt: tokens.refreshExpiresAt,
  };
}

/** The response body: the access token and who is logged in. */
export function toAuthResult(
  user: AuthUser,
  tokens: { accessToken: string; expiresIn: number },
  isNewUser: boolean,
): AuthResult {
  return {
    accessToken: tokens.accessToken,
    expiresIn: tokens.expiresIn,
    user: { id: user.id, role: user.role, name: user.name, phone: user.phone, email: user.email },
    isNewUser,
  };
}
