import { createHmac } from 'node:crypto';
import { ErrorCode } from '@adsapp/shared';
import type { ConfigService } from '@nestjs/config';
import type { AppError } from '../../common/errors/app-error';
import type { Env } from '../../config/env.schema';
import { RazorpayClient } from './razorpay.client';

const config = (values: Partial<Env>) =>
  ({ get: (key: keyof Env) => values[key] }) as unknown as ConfigService<Env, true>;

describe('RazorpayClient (rule 11)', () => {
  const client = new RazorpayClient(
    config({
      RAZORPAY_KEY_ID: 'rzp_test_1',
      RAZORPAY_KEY_SECRET: 'key-secret',
      RAZORPAY_WEBHOOK_SECRET: 'hook-secret',
      RAZORPAY_API_URL: 'https://api.razorpay.com/v1',
    }),
  );

  it('accepts only Checkout signatures made with the key secret', () => {
    const good = createHmac('sha256', 'key-secret').update('pay_1|sub_1').digest('hex');
    expect(client.verifyCheckout('pay_1', 'sub_1', good)).toBe(true);
    expect(client.verifyCheckout('pay_2', 'sub_1', good)).toBe(false);
    expect(client.verifyCheckout('pay_1', 'sub_1', 'x'.repeat(64))).toBe(false);
  });

  it('accepts only order Checkout signatures (event posts) made with the key secret', () => {
    const good = createHmac('sha256', 'key-secret').update('order_1|pay_1').digest('hex');
    expect(client.verifyOrderCheckout('order_1', 'pay_1', good)).toBe(true);
    expect(client.verifyOrderCheckout('order_2', 'pay_1', good)).toBe(false);
    expect(client.verifyOrderCheckout('pay_1', 'order_1', good)).toBe(false);
  });

  it('accepts only webhooks signed over the exact raw body', () => {
    const body = Buffer.from('{"event":"subscription.charged"}');
    const good = createHmac('sha256', 'hook-secret').update(body).digest('hex');
    expect(client.verifyWebhook(body, good)).toBe(true);
    expect(client.verifyWebhook(Buffer.from('{"event": "subscription.charged"}'), good)).toBe(
      false,
    );
    expect(client.verifyWebhook(body, undefined)).toBe(false);
  });

  it('without keys (KYC pending) payments are unavailable and nothing verifies', async () => {
    const off = new RazorpayClient(config({ RAZORPAY_API_URL: 'https://api.razorpay.com/v1' }));
    expect(off.enabled).toBe(false);
    expect(off.verifyCheckout('pay_1', 'sub_1', 'sig')).toBe(false);
    await expect(off.fetchPayment('pay_1').catch((e: AppError) => e.code)).resolves.toBe(
      ErrorCode.PAYMENTS_UNAVAILABLE,
    );
  });
});
