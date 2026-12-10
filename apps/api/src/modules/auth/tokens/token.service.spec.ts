import type { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../../common/errors/app-error';
import type { Env } from '../../../config/env.schema';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { kindOf, TokenService } from './token.service';
import { argOf } from '../../../testing/mock-args';

const CONFIG: Record<string, unknown> = {
  JWT_ACCESS_TTL: 900,
  JWT_REFRESH_TTL: 30 * 86400,
  ADMIN_IDLE_TIMEOUT: 1800,
  JWT_REFRESH_SECRET: 'test-refresh-secret',
};
const client = { ip: '1.2.3.4', userAgent: 'jest' };
const activeUser = { id: 'u1', role: 'user' as const, status: 'active' as const };

describe('TokenService', () => {
  const session = {
    create: jest.fn(),
    findUnique: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
    count: jest.fn(),
  };
  const tx = { session, $queryRaw: jest.fn() };
  const prisma = {
    session,
    $transaction: jest.fn((fn: (db: typeof tx) => unknown) => fn(tx)),
  };
  const jwt = new JwtService({ secret: 'test-access-secret' });
  const config = { get: (key: string) => CONFIG[key] } as unknown as ConfigService<Env, true>;
  let service: TokenService;

  const storedSession = (overrides: Record<string, unknown> = {}) => ({
    id: 's1',
    userId: 'u1',
    familyId: 'fam1',
    expiresAt: new Date(Date.now() + 60_000),
    revokedAt: null,
    replacedById: null,
    user: activeUser,
    ...overrides,
  });
  const errorCode = (promise: Promise<unknown>) => promise.catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.session.create.mockResolvedValue({ id: 's2' });
    prisma.session.count.mockResolvedValue(1); // the family is still logged in
    service = new TokenService(prisma as unknown as PrismaService, jwt, config);
  });

  it('issues a verifiable access token and stores only a hash of the refresh token', async () => {
    const tokens = await service.issue(activeUser, client);

    const claims = await service.verifyAccess(tokens.accessToken);
    expect(claims).toMatchObject({ sub: 'u1', role: 'user' });
    const { data } = argOf<{ data: { tokenHash: string; familyId: string } }>(
      prisma.session.create,
    );
    expect(claims.sid).toBe(data.familyId);
    expect(data.tokenHash).not.toBe(tokens.refreshToken);
    expect(tokens.expiresIn).toBe(900);
  });

  it('gives admin sessions the 30-minute idle lifetime', async () => {
    const before = Date.now();
    const tokens = await service.issue({ id: 'a1', role: 'manager' }, client);
    const ms = tokens.refreshExpiresAt.getTime() - before;
    expect(ms).toBeGreaterThanOrEqual(1800_000);
    expect(ms).toBeLessThan(1801_000);
  });

  it('rotates: new session in the same family, old one revoked and linked', async () => {
    prisma.session.findUnique.mockResolvedValue(storedSession());

    const tokens = await service.rotate('old-token', 'user', client);

    expect(tx.$queryRaw).toHaveBeenCalled(); // row locked first (SEC-11)
    expect(argOf<{ data: unknown }>(prisma.session.create).data).toMatchObject({
      familyId: 'fam1',
    });
    expect(prisma.session.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: { revokedAt: expect.any(Date) as Date, replacedById: 's2' },
    });
    expect(tokens.refreshToken).toEqual(expect.any(String));
  });

  it('treats reuse of a rotated token as theft and revokes the whole family', async () => {
    prisma.session.findUnique.mockResolvedValue(
      storedSession({ revokedAt: new Date(Date.now() - 60_000), replacedById: 's0' }),
    );

    await expect(errorCode(service.rotate('old-token', 'user', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );
    expect(prisma.session.updateMany).toHaveBeenCalledWith({
      where: { familyId: 'fam1', revokedAt: null },
      data: { revokedAt: expect.any(Date) as Date },
    });
    expect(prisma.session.create).not.toHaveBeenCalled();
  });

  it('within the grace window: an access token only, never a new session (SEC-11)', async () => {
    prisma.session.findUnique.mockResolvedValue(
      storedSession({ revokedAt: new Date(Date.now() - 2_000), replacedById: 's0' }),
    );
    const tokens = await service.rotate('old-token', 'user', client);
    await expect(service.verifyAccess(tokens.accessToken)).resolves.toMatchObject({
      sub: 'u1',
      sid: 'fam1',
    });
    expect(tokens.refreshToken).toBeNull();
    expect(prisma.session.create).not.toHaveBeenCalled();
    expect(prisma.session.updateMany).not.toHaveBeenCalled();
  });

  it('within the grace window, a family that logged out meanwhile is expired', async () => {
    prisma.session.findUnique.mockResolvedValue(
      storedSession({ revokedAt: new Date(Date.now() - 2_000), replacedById: 's0' }),
    );
    prisma.session.count.mockResolvedValue(0);
    await expect(errorCode(service.rotate('old-token', 'user', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );
  });

  it('rejects logged-out (revoked, not rotated) tokens even inside the grace window', async () => {
    prisma.session.findUnique.mockResolvedValue(storedSession({ revokedAt: new Date() }));
    await expect(errorCode(service.rotate('t', 'user', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );
  });

  it('rejects expired, unknown and wrong-app tokens', async () => {
    prisma.session.findUnique.mockResolvedValueOnce(
      storedSession({ expiresAt: new Date(Date.now() - 1) }),
    );
    await expect(errorCode(service.rotate('t', 'user', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );

    prisma.session.findUnique.mockResolvedValueOnce(null);
    await expect(errorCode(service.rotate('t', 'user', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );

    // A user session presented to the admin refresh endpoint.
    prisma.session.findUnique.mockResolvedValueOnce(storedSession());
    await expect(errorCode(service.rotate('t', 'admin', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );

    // Staff sessions (S-18) work only with the staff cookie, and the other way round.
    const staffUser = { ...activeUser, role: 'staff' as const };
    prisma.session.findUnique.mockResolvedValueOnce(storedSession({ user: staffUser }));
    await expect(errorCode(service.rotate('t', 'user', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );
    prisma.session.findUnique.mockResolvedValueOnce(storedSession());
    await expect(errorCode(service.rotate('t', 'staff', client))).resolves.toBe(
      ErrorCode.SESSION_EXPIRED,
    );
  });

  it('maps roles to their app: staff, admins, and everyone else', () => {
    expect(kindOf('staff')).toBe('staff');
    expect(kindOf('manager')).toBe('admin');
    expect(kindOf('owner')).toBe('user');
    expect(kindOf('user')).toBe('user');
  });

  it('refuses to refresh a blocked user and revokes their sessions', async () => {
    prisma.session.findUnique.mockResolvedValue(
      storedSession({ user: { ...activeUser, status: 'blocked' } }),
    );
    await expect(errorCode(service.rotate('t', 'user', client))).resolves.toBe(
      ErrorCode.ACCOUNT_BLOCKED,
    );
    expect(prisma.session.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { familyId: 'fam1', revokedAt: null } }),
    );
  });
});
