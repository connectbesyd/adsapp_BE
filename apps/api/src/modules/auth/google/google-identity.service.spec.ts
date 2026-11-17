import type { ConfigService } from '@nestjs/config';
import { ErrorCode } from '@adsapp/shared';
import { OAuth2Client } from 'google-auth-library';
import type { AppError } from '../../../common/errors/app-error';
import type { Env } from '../../../config/env.schema';
import { GoogleIdentityService } from './google-identity.service';

const config = (clientIds: string[]) =>
  ({ get: () => clientIds }) as unknown as ConfigService<Env, true>;

describe('GoogleIdentityService', () => {
  const verifyIdToken = jest.spyOn(OAuth2Client.prototype, 'verifyIdToken');
  const errorCode = (promise: Promise<unknown>) => promise.catch((e: AppError) => e.code);
  const ticket = (payload: Record<string, unknown>) =>
    ({ getPayload: () => payload }) as unknown as Awaited<
      ReturnType<OAuth2Client['verifyIdToken']>
    >;

  afterEach(() => verifyIdToken.mockReset());

  it('returns GOOGLE_UNAVAILABLE when no client id is configured', async () => {
    const service = new GoogleIdentityService(config([]));
    await expect(errorCode(service.verify('token'))).resolves.toBe(ErrorCode.GOOGLE_UNAVAILABLE);
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it('checks the token against the configured client ids and returns the identity', async () => {
    verifyIdToken.mockResolvedValue(
      ticket({
        sub: 'g-1',
        email: 'Asha@Gmail.com',
        email_verified: true,
        name: ' Asha ',
      }) as never,
    );
    const service = new GoogleIdentityService(config(['web-client-id']));

    await expect(service.verify('token')).resolves.toEqual({
      sub: 'g-1',
      email: 'asha@gmail.com',
      name: 'Asha',
    });
    expect(verifyIdToken).toHaveBeenCalledWith({ idToken: 'token', audience: ['web-client-id'] });
  });

  it('rejects tokens Google does not accept (bad signature, expired, other app)', async () => {
    verifyIdToken.mockRejectedValue(new Error('Wrong recipient') as never);
    const service = new GoogleIdentityService(config(['web-client-id']));
    await expect(errorCode(service.verify('token'))).resolves.toBe(ErrorCode.GOOGLE_TOKEN_INVALID);
  });

  it('rejects accounts whose email Google has not verified', async () => {
    verifyIdToken.mockResolvedValue(
      ticket({ sub: 'g-1', email: 'a@example.com', email_verified: false }) as never,
    );
    const service = new GoogleIdentityService(config(['web-client-id']));
    await expect(errorCode(service.verify('token'))).resolves.toBe(ErrorCode.GOOGLE_TOKEN_INVALID);
  });
});
