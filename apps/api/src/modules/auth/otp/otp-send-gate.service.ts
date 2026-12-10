import { Injectable } from '@nestjs/common';
import { rateLimited } from '../../../common/errors/app-error';
import type { ClientInfo } from '../../../common/http/client-info';
import { RateLimitService } from '../../../common/rate-limit/rate-limit.service';
import { IP_LIMITS, OTP_SEND_HUMAN_FACTOR } from '../auth.constants';
import { captchaRequired, TurnstileService } from '../turnstile.service';

/** Allowance for sends that passed the human check: OTP_SEND_HUMAN_FACTOR times the normal one. */
const HUMAN_LIMIT = {
  ...IP_LIMITS.OTP_SEND,
  limit: IP_LIMITS.OTP_SEND.limit * OTP_SEND_HUMAN_FACTOR,
};

/**
 * The per-IP limit on public code sends (login, owner sign-up), with a
 * "confirm you're human" step instead of a hard stop (audit SEC-2):
 * - up to IP_LIMITS.OTP_SEND (IPv6 /64 20, IPv4 100, IPv6 /48 1,000 per
 *   10 minutes) codes go out with no check;
 * - past it each send needs a Turnstile token (CAPTCHA_REQUIRED { siteKey }),
 *   allowed up to OTP_SEND_HUMAN_FACTOR times more;
 * - past that, RATE_LIMITED.
 * A college Wi-Fi or a busy carrier network keeps logging in; a script stops
 * at the first limit. Requests without a valid token don't count against the
 * human allowance, so a script can't use it up for the real people behind
 * the same IP. With Turnstile off (development and tests) the first limit is
 * a hard stop, as before.
 */
@Injectable()
export class OtpSendGate {
  constructor(
    private readonly rateLimit: RateLimitService,
    private readonly turnstile: TurnstileService,
  ) {}

  async pass(client: ClientInfo, captchaToken: string | undefined): Promise<void> {
    const normal = await this.rateLimit.hitPerIp('otp-send', client.ip, IP_LIMITS.OTP_SEND);
    if (normal.allowed) return;
    if (!this.turnstile.enabled) throw rateLimited(normal.retryAfter);
    if (!captchaToken) throw captchaRequired(this.turnstile.siteKey, false);
    if (!(await this.turnstile.verify(captchaToken, client.ip))) {
      throw captchaRequired(this.turnstile.siteKey, true);
    }
    await this.rateLimit.consumePerIp('otp-send-human', client.ip, HUMAN_LIMIT);
  }
}
