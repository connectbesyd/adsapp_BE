import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../../common/errors/app-error';
import type { RateLimitService } from '../../../common/rate-limit/rate-limit.service';
import type { TurnstileService } from '../turnstile.service';
import { OtpSendGate } from './otp-send-gate.service';

const client = { ip: '203.0.113.7', userAgent: 'jest' };

describe('OtpSendGate (audit SEC-2: human check instead of a hard stop)', () => {
  let normalAllowed: boolean;
  const rateLimit = {
    hitPerIp: jest.fn(() => Promise.resolve({ allowed: normalAllowed, count: 1, retryAfter: 321 })),
    consumePerIp: jest.fn(),
  };
  const turnstile = { enabled: true, siteKey: 'site-key', verify: jest.fn() };
  const gate = new OtpSendGate(
    rateLimit as unknown as RateLimitService,
    turnstile as unknown as TurnstileService,
  );
  const failure = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: AppError) => e,
    );

  beforeEach(() => {
    jest.clearAllMocks();
    normalAllowed = true;
    turnstile.enabled = true;
    turnstile.verify.mockResolvedValue(true);
  });

  it('lets a send through without a check while the IP is under its limit', async () => {
    await gate.pass(client, undefined);
    expect(rateLimit.hitPerIp).toHaveBeenCalledWith(
      'otp-send',
      client.ip,
      expect.objectContaining({ limit: 20, perNetwork: true }),
    );
    expect(turnstile.verify).not.toHaveBeenCalled();
    expect(rateLimit.consumePerIp).not.toHaveBeenCalled();
  });

  it('past the limit asks for the human check, without counting the human allowance', async () => {
    normalAllowed = false;
    const error = await failure(gate.pass(client, undefined));
    expect(error?.code).toBe(ErrorCode.CAPTCHA_REQUIRED);
    expect(error?.details).toEqual({ siteKey: 'site-key' });
    expect(rateLimit.consumePerIp).not.toHaveBeenCalled();
  });

  it('refuses a token that fails the check, without counting the human allowance', async () => {
    normalAllowed = false;
    turnstile.verify.mockResolvedValue(false);
    await expect(failure(gate.pass(client, 'bad'))).resolves.toHaveProperty(
      'code',
      ErrorCode.CAPTCHA_REQUIRED,
    );
    expect(turnstile.verify).toHaveBeenCalledWith('bad', client.ip);
    expect(rateLimit.consumePerIp).not.toHaveBeenCalled();
  });

  it('with a good token counts it against 10 times the limit', async () => {
    normalAllowed = false;
    await gate.pass(client, 'good');
    expect(rateLimit.consumePerIp).toHaveBeenCalledWith(
      'otp-send-human',
      client.ip,
      expect.objectContaining({ limit: 200, windowSeconds: 600, perNetwork: true }),
    );
  });

  it('with Turnstile off (development, tests) the limit is a hard stop', async () => {
    normalAllowed = false;
    turnstile.enabled = false;
    const error = await failure(gate.pass(client, 'good'));
    expect(error?.code).toBe(ErrorCode.RATE_LIMITED);
    expect(error?.details).toEqual({ retryAfter: 321 });
    expect(turnstile.verify).not.toHaveBeenCalled();
  });
});
