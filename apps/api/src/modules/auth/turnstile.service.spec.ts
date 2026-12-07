import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import { TurnstileService } from './turnstile.service';

describe('TurnstileService (admin login, audit S2)', () => {
  const config = (keys: Record<string, string | undefined>) =>
    ({ get: (key: string) => keys[key] }) as unknown as ConfigService<Env, true>;
  const service = new TurnstileService(
    config({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' }),
  );
  const fetchMock = jest.spyOn(global, 'fetch');
  const answer = (body: unknown, status = 200) =>
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

  afterEach(() => fetchMock.mockReset());
  afterAll(() => fetchMock.mockRestore());

  it('sends the secret, token and IP to Cloudflare and accepts a passed check', async () => {
    answer({ success: true });
    await expect(service.verify('tok', '1.2.3.4')).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const body = init.body as URLSearchParams;
    expect(body.get('secret')).toBe('secret');
    expect(body.get('response')).toBe('tok');
    expect(body.get('remoteip')).toBe('1.2.3.4');
  });

  it('refuses a failed check', async () => {
    answer({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    await expect(service.verify('used', null)).resolves.toBe(false);
  });

  it('fails closed when Cloudflare errors or cannot be reached', async () => {
    answer({}, 500);
    await expect(service.verify('tok', null)).resolves.toBe(false);
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    await expect(service.verify('tok', null)).resolves.toBe(false);
  });

  it('is off without keys', () => {
    expect(service.enabled).toBe(true);
    expect(new TurnstileService(config({})).enabled).toBe(false);
  });
});
