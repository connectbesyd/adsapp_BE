import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Env } from '../../config/env.schema';
import type { AlertService } from '../../infra/alerts/alerts.module';
import { WhatsappClient } from '../../infra/whatsapp/whatsapp.client';
import type { WhatsappAlertsService } from './whatsapp-alerts.service';
import { WhatsappWebhookService } from './whatsapp-webhook.service';

const SECRET = 'app-secret-for-tests';

function client(): WhatsappClient {
  const env: Partial<Env> = {
    WHATSAPP_ENABLED: true,
    NODE_ENV: 'test',
    WHATSAPP_API_URL: 'https://graph.facebook.com/v23.0',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_ACCESS_TOKEN: 'token',
    WHATSAPP_APP_SECRET: SECRET,
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'verify-me',
    WHATSAPP_ORDER_TEMPLATE: 'shop_new_order',
    WHATSAPP_CODE_TEMPLATE: 'adsapp_verification_code',
    WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    WHATSAPP_DAILY_LIMIT: 100,
  };
  const config = { get: (key: keyof Env) => env[key] } as unknown as ConfigService<Env, true>;
  return new WhatsappClient(config, {} as Redis, { send: jest.fn() } as unknown as AlertService);
}

const sign = (raw: Buffer) => `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`;

const body = (statuses: unknown[]) =>
  Buffer.from(
    JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: { statuses } }] }],
    }),
  );

describe('WhatsappWebhookService (S-25)', () => {
  const alerts = { markStatus: jest.fn(), markFailed: jest.fn() };
  const service = new WhatsappWebhookService(client(), alerts as unknown as WhatsappAlertsService);

  beforeEach(() => jest.clearAllMocks());

  it('answers Meta’s handshake only with the right token', () => {
    expect(service.challenge('subscribe', 'verify-me', '12345')).toBe('12345');
    expect(() => service.challenge('subscribe', 'wrong', '12345')).toThrow();
  });

  it('refuses a body without a valid signature', async () => {
    const raw = body([{ id: 'wamid.1', status: 'delivered', timestamp: '1765780000' }]);
    await expect(service.handle(raw, 'sha256=00')).rejects.toThrow('Bad webhook signature');
    await expect(service.handle(raw, undefined)).rejects.toThrow();
    expect(alerts.markStatus).not.toHaveBeenCalled();
  });

  it('applies delivery updates', async () => {
    const raw = body([
      { id: 'wamid.1', status: 'delivered', timestamp: '1765780000' },
      { id: 'wamid.2', status: 'read', timestamp: '1765780060' },
    ]);
    await service.handle(raw, sign(raw));
    expect(alerts.markStatus).toHaveBeenCalledWith(
      'wamid.1',
      'delivered',
      new Date(1_765_780_000_000),
    );
    expect(alerts.markStatus).toHaveBeenCalledWith('wamid.2', 'read', new Date(1_765_780_060_000));
  });

  it('a failed message is settled with WhatsApp’s reason', async () => {
    const raw = body([
      {
        id: 'wamid.3',
        status: 'failed',
        timestamp: '1765780000',
        errors: [{ code: 131026, title: 'Message undeliverable' }],
      },
    ]);
    await service.handle(raw, sign(raw));
    expect(alerts.markFailed).toHaveBeenCalledWith(
      { providerMessageId: 'wamid.3' },
      'WhatsApp: Message undeliverable (131026)',
    );
  });
});
