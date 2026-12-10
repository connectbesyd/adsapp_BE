import type { Request, Response } from 'express';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { AuthSessionService } from './auth-session.service';
import type { AuthCookies } from './tokens/auth-cookies';
import type { TokenService } from './tokens/token.service';

describe('AuthSessionService.refresh', () => {
  const user = { id: 'u1', role: 'user', name: 'Asha', phone: null, email: null };
  const tokens = { rotate: jest.fn() };
  const cookies = { read: jest.fn(() => 'old-token'), set: jest.fn(), clear: jest.fn() };
  const prisma = { user: { findUniqueOrThrow: jest.fn(() => Promise.resolve(user)) } };
  const service = new AuthSessionService(
    tokens as unknown as TokenService,
    cookies as unknown as AuthCookies,
    prisma as unknown as PrismaService,
  );
  const req = { ip: '1.2.3.4', get: () => 'jest' } as unknown as Request;
  const res = {} as Response;

  beforeEach(() => jest.clearAllMocks());

  it('a normal refresh sets the new cookie', async () => {
    const expires = new Date();
    tokens.rotate.mockResolvedValue({
      accessToken: 'a',
      expiresIn: 900,
      userId: 'u1',
      refreshToken: 'new',
      refreshExpiresAt: expires,
    });
    const result = await service.refresh(req, res, 'user');
    expect(cookies.set).toHaveBeenCalledWith(res, 'user', 'new', expires);
    expect(result.accessToken).toBe('a');
  });

  it('inside the grace window: access token only, the cookie is left alone (SEC-11)', async () => {
    tokens.rotate.mockResolvedValue({
      accessToken: 'a2',
      expiresIn: 900,
      userId: 'u1',
      refreshToken: null,
      refreshExpiresAt: null,
    });
    const result = await service.refresh(req, res, 'user');
    expect(result).toMatchObject({ accessToken: 'a2', user: { id: 'u1' }, isNewUser: false });
    expect(cookies.set).not.toHaveBeenCalled();
    expect(cookies.clear).not.toHaveBeenCalled();
  });
});
