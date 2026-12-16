import type { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';
import type { Env } from '../../config/env.schema';
import type { AlertService } from '../alerts/alerts.module';
import { WhatsappApiError, WhatsappClient } from './whatsapp.client';

function make(over: Partial<Env> = {}) {
  const env: Partial<Env> = {
    WHATSAPP_ENABLED: true,
    NODE_ENV: 'test',
    WHATSAPP_API_URL: 'https://graph.facebook.com/v23.0',
    WHATSAPP_PHONE_NUMBER_ID: '123',
    WHATSAPP_ACCESS_TOKEN: 'token',
    WHATSAPP_APP_SECRET: 'secret',
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: 'verify',
    WHATSAPP_ORDER_TEMPLATE: 'shop_new_order',
    WHATSAPP_CODE_TEMPLATE: 'adsapp_verification_code',
    WHATSAPP_TEMPLATE_LANGUAGE: 'en',
    WHATSAPP_DAILY_LIMIT: 10,
    ...over,
  };
  let count = 0;
  const redis = { incr: jest.fn(() => Promise.resolve(++count)), expire: jest.fn() };
  const alerts = { send: jest.fn() };
  const config = { get: (key: keyof Env) => env[key] } as unknown as ConfigService<Env, true>;
  const client = new WhatsappClient(
    config,
    redis as unknown as Redis,
    alerts as unknown as AlertService,
  );
  return { client, redis, alerts };
}

const reply = (status: number, json: unknown) =>
  Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(json) });

describe('WhatsappClient (S-25)', () => {
  const fetchMock = jest.fn();
  beforeAll(() => {
    global.fetch = fetchMock;
  });
  beforeEach(() => fetchMock.mockReset());

  it('sends the order template with the number without "+" and a URL button', async () => {
    fetchMock.mockReturnValue(reply(200, { messages: [{ id: 'wamid.1' }] }));
    const { client } = make();
    expect(await client.sendOrderAlert('+919876543210', ['1', 'a\nb'], 'o1')).toEqual({
      id: 'wamid.1',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v23.0/123/messages');
    const sent = JSON.parse(init.body as string) as {
      template: { components: { parameters: { text: string }[] }[] };
    };
    expect(sent).toMatchObject({
      messaging_product: 'whatsapp',
      to: '919876543210',
      type: 'template',
      template: { name: 'shop_new_order', language: { code: 'en' } },
    });
    expect(sent.template.components[0]!.parameters[1]!.text).toBe('a b');
    expect(sent.template.components[1]).toMatchObject({
      type: 'button',
      sub_type: 'url',
      parameters: [{ type: 'text', text: 'o1' }],
    });
  });

  it('a refused message is permanent; 5xx and throttling are not', async () => {
    const { client } = make();
    fetchMock.mockReturnValueOnce(
      reply(400, { error: { code: 131026, message: 'Message undeliverable' } }),
    );
    await expect(client.sendOrderAlert('+919876543210', [], 'o1')).rejects.toMatchObject({
      permanent: true,
      code: 131026,
    });
    fetchMock.mockReturnValueOnce(reply(503, {}));
    await expect(client.sendOrderAlert('+919876543210', [], 'o1')).rejects.toMatchObject({
      permanent: false,
    });
    fetchMock.mockReturnValueOnce(reply(400, { error: { code: 130429, message: 'Rate limit' } }));
    await expect(client.sendOrderAlert('+919876543210', [], 'o1')).rejects.toMatchObject({
      permanent: false,
    });
    fetchMock.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(client.sendOrderAlert('+919876543210', [], 'o1')).rejects.toBeInstanceOf(
      WhatsappApiError,
    );
  });

  it('stops order alerts at the daily ceiling and alerts the team', async () => {
    fetchMock.mockReturnValue(reply(200, { messages: [{ id: 'wamid.x' }] }));
    const { client, alerts } = make({ WHATSAPP_DAILY_LIMIT: 2 });
    await client.sendOrderAlert('+919876543210', [], 'o1');
    await client.sendOrderAlert('+919876543210', [], 'o2');
    await expect(client.sendOrderAlert('+919876543210', [], 'o3')).rejects.toMatchObject({
      permanent: true,
    });
    expect(alerts.send).toHaveBeenCalledWith(expect.stringContaining('ceiling of 2'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("codes don't use the order-alert budget (OtpService caps them)", async () => {
    fetchMock.mockReturnValue(reply(200, { messages: [{ id: 'wamid.x' }] }));
    const { client, redis } = make({ WHATSAPP_DAILY_LIMIT: 1 });
    await client.sendCode('+919876543210', '123456');
    await client.sendCode('+919876543210', '123456');
    expect(redis.incr).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('marks numbers WhatsApp cannot reach', async () => {
    fetchMock.mockReturnValueOnce(
      reply(400, { error: { code: 131026, message: 'undeliverable' } }),
    );
    const { client } = make();
    const error = await client.sendCode('+919876543210', '123456').catch((e: unknown) => e);
    expect(error).toMatchObject({ permanent: true, badRecipient: true });
    fetchMock.mockReturnValueOnce(reply(400, { error: { code: 132001, message: 'no template' } }));
    const other = await client.sendCode('+919876543210', '123456').catch((e: unknown) => e);
    expect(other).toMatchObject({ permanent: true, badRecipient: false });
  });

  it('switched off: logged outside production, refused in production, never sent', async () => {
    const dev = make({ WHATSAPP_ENABLED: false }).client;
    expect(dev.available).toBe(true);
    expect((await dev.sendCode('+919876543210', '123456')).id).toMatch(/^dev-/);
    const prod = make({ WHATSAPP_ENABLED: false, NODE_ENV: 'production' }).client;
    expect(prod.available).toBe(false);
    await expect(prod.sendCode('+919876543210', '123456')).rejects.toMatchObject({
      permanent: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
