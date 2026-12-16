import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { indiaDate } from '@adsapp/shared';
import type Redis from 'ioredis';
import { type Env } from '../../config/env.schema';
import { AlertService } from '../alerts/alerts.module';
import { REDIS } from '../redis/redis.module';

/**
 * A send that failed. `permanent`: WhatsApp refused it (bad number, template
 * problem, daily ceiling), so retrying won't help; otherwise (network, 5xx,
 * throttling) the job retries.
 */
export class WhatsappApiError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
    readonly code?: number,
  ) {
    super(message);
  }

  /** WhatsApp can't deliver to this number (not on WhatsApp, or not allowed while testing). */
  get badRecipient(): boolean {
    return this.code != null && RECIPIENT_CODES.has(this.code);
  }
}

interface TemplateComponent {
  type: 'body' | 'button';
  sub_type?: 'url';
  index?: string;
  parameters: { type: 'text'; text: string }[];
}

/** WhatsApp error codes that mean "try again later" (throughput and rate limits). */
const RETRYABLE_CODES = new Set([4, 80007, 130429, 131016, 131048, 131056, 133016]);
/** WhatsApp error codes that mean "this number can't get messages". */
const RECIPIENT_CODES = new Set([131026, 131030]);

/**
 * Meta's WhatsApp Cloud API (S-25): sends approved template messages from
 * Adsapp's business number (order alerts, and every phone OTP: there is no
 * SMS) and checks webhook signatures. Order alerts are capped per India day
 * (WHATSAPP_DAILY_LIMIT) with a Discord alert at 80% and at the ceiling;
 * codes have their own ceiling in OtpService (WHATSAPP_CODE_DAILY_LIMIT), so
 * a flood of login requests can't stop shops' paid alerts. With WHATSAPP_ENABLED=false
 * nothing is sent: outside production the message is written to the log and
 * a fake id returned, so the whole flow can be tried locally.
 */
@Injectable()
export class WhatsappClient {
  private readonly logger = new Logger(WhatsappClient.name);
  readonly enabled: boolean;
  private readonly isProduction: boolean;
  private readonly apiUrl: string;
  private readonly phoneNumberId: string | undefined;
  private readonly token: string | undefined;
  private readonly appSecret: string | undefined;
  readonly verifyToken: string | undefined;
  private readonly orderTemplate: string;
  private readonly codeTemplate: string;
  private readonly language: string;
  private readonly dailyLimit: number;

  constructor(
    config: ConfigService<Env, true>,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly alerts: AlertService,
  ) {
    this.enabled = config.get('WHATSAPP_ENABLED', { infer: true });
    this.isProduction = config.get('NODE_ENV', { infer: true }) === 'production';
    this.apiUrl = config.get('WHATSAPP_API_URL', { infer: true }).replace(/\/+$/, '');
    this.phoneNumberId = config.get('WHATSAPP_PHONE_NUMBER_ID', { infer: true });
    this.token = config.get('WHATSAPP_ACCESS_TOKEN', { infer: true });
    this.appSecret = config.get('WHATSAPP_APP_SECRET', { infer: true });
    this.verifyToken = config.get('WHATSAPP_WEBHOOK_VERIFY_TOKEN', { infer: true });
    this.orderTemplate = config.get('WHATSAPP_ORDER_TEMPLATE', { infer: true });
    this.codeTemplate = config.get('WHATSAPP_CODE_TEMPLATE', { infer: true });
    this.language = config.get('WHATSAPP_TEMPLATE_LANGUAGE', { infer: true });
    this.dailyLimit = config.get('WHATSAPP_DAILY_LIMIT', { infer: true });
  }

  /** Messages can go out: really, or into the log outside production. */
  get available(): boolean {
    return this.enabled || !this.isProduction;
  }

  /**
   * The order alert template. Its body has 8 variables: order number, shop,
   * customer name, customer phone, address, items, total, note; its URL
   * button ends with {{1}} = the order id.
   */
  sendOrderAlert(to: string, body: string[], orderId: string): Promise<{ id: string }> {
    return this.send(to, this.orderTemplate, true, [
      { type: 'body', parameters: body.map((text) => ({ type: 'text', text: param(text) })) },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: orderId }],
      },
    ]);
  }

  /**
   * The authentication ("copy code") template with a one-time code. Only
   * OtpService should call this: it counts the codes' own daily ceiling.
   */
  sendCode(to: string, code: string): Promise<{ id: string }> {
    return this.send(to, this.codeTemplate, false, [
      { type: 'body', parameters: [{ type: 'text', text: code }] },
      { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
    ]);
  }

  /** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(app secret, raw body). */
  verifyWebhook(rawBody: Buffer, header: string | undefined): boolean {
    if (!this.appSecret || !header?.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', this.appSecret).update(rawBody).digest();
    const given = Buffer.from(header.slice('sha256='.length), 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private async send(
    to: string,
    template: string,
    countInBudget: boolean,
    components: TemplateComponent[],
  ): Promise<{ id: string }> {
    if (!this.enabled) {
      if (this.isProduction) throw new WhatsappApiError('WhatsApp is not set up', true);
      const texts = components.flatMap((c) => c.parameters.map((p) => p.text));
      this.logger.warn(`[WhatsApp disabled] ${template} to ${to}: ${texts.join(' | ')}`);
      return { id: `dev-${randomUUID()}` };
    }
    if (countInBudget) await this.takeBudget();

    let response: Response;
    try {
      response = await fetch(`${this.apiUrl}/${this.phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          // Cloud API wants the number without "+".
          to: to.replace(/^\+/, ''),
          type: 'template',
          template: { name: template, language: { code: this.language }, components },
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new WhatsappApiError(
        `WhatsApp request failed: ${error instanceof Error ? error.message : 'network error'}`,
        false,
      );
    }
    const json = (await response.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { code?: number; message?: string; error_data?: { details?: string } };
    };
    if (response.ok && json.messages?.[0]?.id) return { id: json.messages[0].id };

    const code = json.error?.code;
    const detail =
      json.error?.error_data?.details ?? json.error?.message ?? `HTTP ${response.status}`;
    const retryable =
      response.status >= 500 ||
      response.status === 429 ||
      (code != null && RETRYABLE_CODES.has(code));
    if (response.status === 401 || code === 190) {
      void this.alerts.send(
        'WhatsApp access token was refused: order alerts and phone login codes are failing.',
      );
    }
    throw new WhatsappApiError(`WhatsApp: ${detail}`.slice(0, 500), !retryable, code);
  }

  /** One count for every order alert of the India day; stops a runaway bill. */
  private async takeBudget(): Promise<void> {
    const key = `whatsapp:day:${indiaDate()}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, 2 * 86_400);
    const limit = this.dailyLimit;
    if (count === Math.ceil(limit * 0.8)) {
      void this.alerts.send(`WhatsApp messages today: ${count} of ${limit} (80%).`);
    }
    if (count > limit) {
      if (count === limit + 1) {
        void this.alerts.send(
          `WhatsApp daily ceiling of ${limit} reached: alerts stop until midnight (India). Raise WHATSAPP_DAILY_LIMIT if this is real traffic.`,
        );
      }
      throw new WhatsappApiError('Daily WhatsApp limit reached', true);
    }
  }
}

/**
 * A template variable: WhatsApp refuses new lines, tabs and more than 4
 * spaces in a row, and empty values.
 */
export function param(text: string): string {
  const clean = text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  return clean.length > 0 ? clean : '-';
}
