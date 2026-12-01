import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { type Env } from '../../config/env.schema';

/** The fields of Razorpay entities this app reads. */
export interface RazorpaySubscription {
  id: string;
  plan_id: string;
  /** created, authenticated, active, pending, halted, cancelled, completed, expired, paused */
  status: string;
  current_start: number | null;
  current_end: number | null;
  charge_at: number | null;
  start_at: number | null;
  short_url: string | null;
  notes: Record<string, string> | unknown[] | null;
}

export interface RazorpayPayment {
  id: string;
  amount: number;
  amount_refunded: number;
  status: string;
  method: string | null;
  captured: boolean;
  created_at: number;
  error_description?: string | null;
  notes?: Record<string, string> | unknown[] | null;
  subscription_id?: string | null;
  /** Set for one-time payments made against an order (event posts). */
  order_id?: string | null;
}

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  /** created, attempted, paid */
  status: string;
  receipt: string | null;
}

export interface RazorpayRefund {
  id: string;
  payment_id: string;
  amount: number;
  status: string;
}

/**
 * Razorpay REST API over fetch (Subscriptions and Payments; PRD §13.3), with
 * the key pair from RAZORPAY_*. `enabled` is false until the keys are set
 * (KYC pending): online payment is then unavailable and the super admin
 * grants plans by hand (PRD §15).
 */
@Injectable()
export class RazorpayClient {
  private readonly logger = new Logger(RazorpayClient.name);
  readonly keyId: string | undefined;
  private readonly keySecret: string | undefined;
  private readonly webhookSecret: string | undefined;
  private readonly api: string;

  constructor(config: ConfigService<Env, true>) {
    this.keyId = config.get('RAZORPAY_KEY_ID', { infer: true });
    this.api = config.get('RAZORPAY_API_URL', { infer: true }).replace(/\/+$/, '');
    this.keySecret = config.get('RAZORPAY_KEY_SECRET', { infer: true });
    this.webhookSecret = config.get('RAZORPAY_WEBHOOK_SECRET', { infer: true });
  }

  get enabled(): boolean {
    return !!(this.keyId && this.keySecret);
  }

  /** A monthly plan at this price (incl. GST). A price change needs a new plan. */
  createPlan(input: { name: string; amount: number; notes?: Record<string, string> }) {
    return this.call<{ id: string }>('POST', '/plans', {
      period: 'monthly',
      interval: 1,
      item: { name: input.name, amount: input.amount, currency: 'INR' },
      notes: input.notes ?? {},
    });
  }

  /** Monthly, renewing up to `totalCount` times; `startAt` (unix seconds) delays the first charge. */
  createSubscription(input: {
    planId: string;
    totalCount: number;
    notes: Record<string, string>;
    startAt?: number;
  }) {
    return this.call<RazorpaySubscription>('POST', '/subscriptions', {
      plan_id: input.planId,
      total_count: input.totalCount,
      quantity: 1,
      customer_notify: 1,
      notes: input.notes,
      ...(input.startAt && { start_at: input.startAt }),
    });
  }

  fetchSubscription(id: string) {
    return this.call<RazorpaySubscription>('GET', `/subscriptions/${encodeURIComponent(id)}`);
  }

  /** atCycleEnd: runs to the end of the paid month; otherwise ends now. */
  cancelSubscription(id: string, atCycleEnd: boolean) {
    return this.call<RazorpaySubscription>(
      'POST',
      `/subscriptions/${encodeURIComponent(id)}/cancel`,
      {
        cancel_at_cycle_end: atCycleEnd ? 1 : 0,
      },
    );
  }

  /**
   * A one-time order (event posts, U-31) for this amount incl. GST. Payments
   * against it are captured automatically. `receipt` is our payment id.
   */
  createOrder(input: { amount: number; receipt: string; notes: Record<string, string> }) {
    return this.call<RazorpayOrder>('POST', '/orders', {
      amount: input.amount,
      currency: 'INR',
      receipt: input.receipt,
      notes: input.notes,
      payment_capture: 1,
    });
  }

  fetchPayment(id: string) {
    return this.call<RazorpayPayment>('GET', `/payments/${encodeURIComponent(id)}`);
  }

  refund(paymentId: string, amount: number, notes: Record<string, string>) {
    return this.call<RazorpayRefund>('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, {
      amount,
      notes,
    });
  }

  /** Checkout's signature: HMAC-SHA256(payment_id + "|" + subscription_id, key secret). */
  verifyCheckout(paymentId: string, subscriptionId: string, signature: string): boolean {
    if (!this.keySecret) return false;
    return safeEqual(hmac(this.keySecret, `${paymentId}|${subscriptionId}`), signature);
  }

  /** Checkout's signature for an order: HMAC-SHA256(order_id + "|" + payment_id, key secret). */
  verifyOrderCheckout(orderId: string, paymentId: string, signature: string): boolean {
    if (!this.keySecret) return false;
    return safeEqual(hmac(this.keySecret, `${orderId}|${paymentId}`), signature);
  }

  /** Webhook signature: HMAC-SHA256(raw body, webhook secret) in X-Razorpay-Signature. */
  verifyWebhook(rawBody: Buffer, signature: string | undefined): boolean {
    if (!this.webhookSecret || !signature) return false;
    return safeEqual(hmac(this.webhookSecret, rawBody), signature);
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    if (!this.enabled) throw paymentsUnavailable();
    const auth = Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64');
    let res: Response;
    try {
      res = await fetch(this.api + path, {
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      this.logger.error(`Razorpay ${method} ${path} failed: ${String(error)}`);
      throw paymentsUnavailable('Payment service is not reachable. Try again in a minute.');
    }
    const json = (await res.json().catch(() => ({}))) as T & {
      error?: { code?: string; description?: string };
    };
    if (!res.ok) {
      this.logger.error(
        `Razorpay ${method} ${path}: ${res.status} ${json.error?.code} ${json.error?.description}`,
      );
      throw new RazorpayError(res.status, json.error?.description ?? 'Razorpay request failed');
    }
    return json;
  }
}

export class RazorpayError extends AppError {
  constructor(
    readonly razorpayStatus: number,
    description: string,
  ) {
    super(
      ErrorCode.PAYMENTS_UNAVAILABLE,
      `Payment service error: ${description}`,
      razorpayStatus >= 500 ? HttpStatus.BAD_GATEWAY : HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
}

export function paymentsUnavailable(
  message = "Online payment isn't available yet. Contact Adsapp support to activate your plan.",
): AppError {
  return new AppError(ErrorCode.PAYMENTS_UNAVAILABLE, message, HttpStatus.SERVICE_UNAVAILABLE);
}

function hmac(secret: string, data: string | Buffer): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

function safeEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && timingSafeEqual(a, b);
}
