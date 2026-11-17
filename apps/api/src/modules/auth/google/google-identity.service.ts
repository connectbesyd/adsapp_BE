import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import { OAuth2Client } from 'google-auth-library';
import { AppError } from '../../../common/errors/app-error';
import { type Env } from '../../../config/env.schema';

/** A Google account whose email Google has verified. */
export interface GoogleIdentity {
  /** Stable Google account id; use this, not the email, to recognise the account. */
  sub: string;
  /** Lower-cased. */
  email: string;
  name: string | null;
}

const invalidToken = () =>
  new AppError(
    ErrorCode.GOOGLE_TOKEN_INVALID,
    'Google sign-in failed. Please try again.',
    HttpStatus.UNAUTHORIZED,
  );

/**
 * Verifies the ID token from Google Identity Services ("Continue with Google")
 * on the web app: signature (Google's public keys, cached by the library),
 * expiry, issuer, and that it was issued to one of GOOGLE_CLIENT_IDS.
 */
@Injectable()
export class GoogleIdentityService {
  private readonly logger = new Logger(GoogleIdentityService.name);
  private readonly client = new OAuth2Client();
  private readonly audiences: string[];

  constructor(config: ConfigService<Env, true>) {
    this.audiences = config.get('GOOGLE_CLIENT_IDS', { infer: true });
  }

  async verify(idToken: string): Promise<GoogleIdentity> {
    if (this.audiences.length === 0) {
      throw new AppError(
        ErrorCode.GOOGLE_UNAVAILABLE,
        'Google sign-in is not available. Please use your phone number.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    let payload;
    try {
      const ticket = await this.client.verifyIdToken({ idToken, audience: this.audiences });
      payload = ticket.getPayload();
    } catch (error) {
      this.logger.debug(`Rejected Google ID token: ${(error as Error).message}`);
      throw invalidToken();
    }

    // Only a Google-verified email may identify or link an Adsapp account.
    if (!payload?.sub || !payload.email || payload.email_verified !== true) throw invalidToken();
    return {
      sub: payload.sub,
      email: payload.email.toLowerCase(),
      name: payload.name?.trim() || null,
    };
  }
}
