import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { type Env } from '../../config/env.schema';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 10_000;

interface SiteverifyResponse {
  success: boolean;
  'error-codes'?: string[];
}

/**
 * CAPTCHA_REQUIRED: the app shows the Turnstile widget with `siteKey` and
 * sends the request again with `captchaToken`. `failed`: a token was sent
 * but didn't pass.
 */
export const captchaRequired = (siteKey: string | undefined, failed: boolean) =>
  new AppError(
    ErrorCode.CAPTCHA_REQUIRED,
    failed
      ? "The check didn't pass. Please confirm you're human again."
      : "Please confirm you're human to continue.",
    HttpStatus.FORBIDDEN,
    { siteKey },
  );

/**
 * Cloudflare Turnstile, the "confirm you're human" check. Used by the admin
 * login once an email has had many wrong passwords from anywhere (audit S2),
 * and by public code sends once an IP or network has sent many codes
 * (OtpSendGate, audit SEC-2): real people pass the check, scripts can't.
 * Off when TURNSTILE_SECRET_KEY is unset (development and tests only; the
 * env schema requires it in production).
 */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);
  private readonly secret: string | undefined;
  /** Public key the admin app renders the widget with. */
  readonly siteKey: string | undefined;

  constructor(config: ConfigService<Env, true>) {
    this.secret = config.get('TURNSTILE_SECRET_KEY', { infer: true });
    this.siteKey = config.get('TURNSTILE_SITE_KEY', { infer: true });
  }

  get enabled(): boolean {
    return Boolean(this.secret && this.siteKey);
  }

  /**
   * Asks Cloudflare whether the browser's token is valid (each token works
   * once). Fails closed: if Cloudflare can't be reached the check fails.
   */
  async verify(token: string, ip: string | null): Promise<boolean> {
    if (!this.secret) return false;
    const body = new URLSearchParams({ secret: this.secret, response: token });
    if (ip) body.set('remoteip', ip);
    try {
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.error(`Turnstile siteverify answered HTTP ${res.status}`);
        return false;
      }
      const data = (await res.json()) as SiteverifyResponse;
      if (!data.success) {
        this.logger.warn(`Turnstile check failed: ${(data['error-codes'] ?? []).join(', ')}`);
      }
      return data.success === true;
    } catch (error) {
      this.logger.error(`Turnstile siteverify failed: ${(error as Error).message}`);
      return false;
    }
  }
}
