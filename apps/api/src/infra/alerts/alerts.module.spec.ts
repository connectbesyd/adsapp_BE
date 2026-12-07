import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import { AlertService } from './alerts.module';

const URL = 'https://discord.com/api/webhooks/1/secret-token';

function service(webhook?: string): AlertService {
  const settings = { DISCORD_ALERT_WEBHOOK_URL: webhook, NODE_ENV: 'staging' };
  return new AlertService({
    get: (k: string) => settings[k as keyof typeof settings],
  } as unknown as ConfigService<Env, true>);
}

describe('AlertService', () => {
  const fetchMock = jest.spyOn(globalThis, 'fetch');
  beforeEach(() => fetchMock.mockReset());
  afterAll(() => fetchMock.mockRestore());

  it('posts the message to the Discord webhook, without pinging anyone', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await service(URL).send('WhatsApp ceiling reached');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(URL);
    const body = JSON.parse((init as RequestInit).body as string) as Record<string, unknown>;
    expect(body.content).toBe('[adsapp staging] WhatsApp ceiling reached');
    expect(body.allowed_mentions).toEqual({ parse: [] });
  });

  it('only logs when no webhook is set', async () => {
    await service().send('hello');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws when Discord is down', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    await expect(service(URL).send('x')).resolves.toBeUndefined();
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    await expect(service(URL).send('x')).resolves.toBeUndefined();
  });
});
