import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.schema';
import { ErrorCode } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { SettingsService } from '../../common/settings/settings.service';
import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { NotifierService } from '../notifications/notifier.service';
import { moveCoins, phoneHash } from './coin-ledger';
import { CodeSignupsService } from './code-signups.service';

const DAY = 86_400_000;
const NOW = new Date('2026-12-02T06:00:00Z');
const SECRET = 'test-phone-secret';

describe('creator codes at sign-up (CR-07, CR-08)', () => {
  let user: Record<string, unknown>;
  let code: Record<string, unknown> | null;
  let usedHash: { id: string } | null;
  let waiting: { id: string; code_id: string }[];
  let settings: Record<string, unknown>;
  const db = {
    user: {
      findUniqueOrThrow: jest.fn(() => Promise.resolve(user)),
      update: jest.fn(),
    },
    creatorCode: {
      findUnique: jest.fn(() => Promise.resolve(code)),
      update: jest.fn().mockResolvedValue({
        creator: { channelHandle: '@adhi', user: { name: 'Adhi K' } },
      }),
    },
    codeSignup: {
      findUnique: jest.fn(() => Promise.resolve(usedHash)),
      create: jest.fn(),
      update: jest.fn(),
    },
    coinTransaction: { create: jest.fn() },
    $queryRaw: jest.fn((strings: TemplateStringsArray) =>
      Promise.resolve(strings.join('').includes('coin_balance') ? [{ coin_balance: 0 }] : waiting),
    ),
  };
  const prisma = { ...db, $transaction: jest.fn((fn: (tx: typeof db) => unknown) => fn(db)) };
  const rateLimit = {
    peek: jest.fn().mockResolvedValue({ count: 0, retryAfter: 0 }),
    consume: jest.fn().mockResolvedValue(undefined),
    consumePerIp: jest.fn(),
  };
  const notifier = { notify: jest.fn() };
  const service = new CodeSignupsService(
    prisma as unknown as PrismaService,
    { get: jest.fn(() => Promise.resolve(settings)) } as unknown as SettingsService,
    rateLimit as unknown as RateLimitService,
    notifier as unknown as NotifierService,
    { get: () => SECRET } as unknown as ConfigService<Env, true>,
  );
  const failure = (p: Promise<unknown>) => p.then(() => null).catch((e: AppError) => e.code);

  beforeEach(() => {
    jest.clearAllMocks();
    settings = { creatorCodesEnabled: true, codeSignupWindowDays: 7, coinsPerSignup: 10 };
    user = {
      role: 'user',
      status: 'active',
      createdAt: new Date(NOW.getTime() - DAY),
      phone: '+919000000002',
      phoneVerifiedAt: new Date(NOW.getTime() - DAY),
      googleSub: null,
      codeSignup: null,
    };
    code = {
      id: 'code1',
      code: 'ADHI-25-W',
      creatorId: 'creator1',
      status: 'active',
      creator: { status: 'active', channelHandle: '@adhi', user: { name: 'Adhi K' } },
    };
    usedHash = null;
    waiting = [{ id: 'su1', code_id: 'code1' }];
  });

  it('a phone account gets the coins at once; the creator gets the point', async () => {
    await expect(service.enter('u1', 'adhi 25-w', '1.2.3.4', NOW)).resolves.toEqual({
      status: 'credited',
      coins: 10,
      creatorName: 'Adhi',
    });
    expect(db.codeSignup.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        codeId: 'code1',
        userId: 'u1',
        signedUpWith: 'phone',
      }) as unknown,
    });
    expect(db.codeSignup.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'credited',
          phoneHash: phoneHash(SECRET, '+919000000002'),
          coins: 10,
        }) as unknown,
      }),
    );
    expect(db.creatorCode.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { signupCount: { increment: 1 } } }),
    );
    expect(db.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amount: 10,
        reason: 'signup_bonus',
        balanceAfter: 10,
      }) as unknown,
    });
  });

  it('an email or Google account waits for a verified phone', async () => {
    user = { ...user, phone: null, phoneVerifiedAt: null, googleSub: 'g1' };
    await expect(service.enter('u1', 'ADHI25W', null, NOW)).resolves.toMatchObject({
      status: 'waiting_for_phone',
    });
    expect(db.coinTransaction.create).not.toHaveBeenCalled();
    const [[sent]] = notifier.notify.mock.calls as [[{ title: string }[]]];
    expect(sent[0]!.title).toBe('Add your phone number');
  });

  it('only new customer accounts, within the window, once', async () => {
    user = { ...user, createdAt: new Date(NOW.getTime() - 8 * DAY) };
    await expect(failure(service.enter('u1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.CODE_WINDOW_CLOSED,
    );
    user = { ...user, createdAt: new Date(NOW.getTime() - DAY), codeSignup: { id: 'x' } };
    await expect(failure(service.enter('u1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.CODE_ALREADY_USED,
    );
    user = { ...user, codeSignup: null, role: 'owner' };
    await expect(failure(service.enter('u1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.FORBIDDEN,
    );
  });

  it('a phone that already had a bonus can’t get another', async () => {
    usedHash = { id: 'other' };
    await expect(failure(service.enter('u1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.CODE_ALREADY_USED,
    );
    expect(db.codeSignup.create).not.toHaveBeenCalled();
  });

  it('unknown, switched-off or revoked codes are invalid and count as wrong', async () => {
    code = null;
    await expect(failure(service.enter('u1', 'NOPE99X', null, NOW))).resolves.toBe(
      ErrorCode.CODE_INVALID,
    );
    expect(rateLimit.consume).toHaveBeenCalled();
    code = {
      id: 'c',
      status: 'active',
      creatorId: 'z',
      creator: { status: 'revoked', user: { name: null } },
    };
    await expect(failure(service.enter('u1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.CODE_INVALID,
    );
  });

  it('10 wrong codes in an hour lock code entry', async () => {
    rateLimit.peek.mockResolvedValueOnce({ count: 10, retryAfter: 1200 });
    await expect(failure(service.enter('u1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.CODE_ENTRY_LOCKED,
    );
  });

  it('a creator can’t use their own code; codes are off until switched on', async () => {
    await expect(failure(service.enter('creator1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.FORBIDDEN,
    );
    settings = { ...settings, creatorCodesEnabled: false };
    await expect(failure(service.enter('u1', 'ADHI25W', null, NOW))).resolves.toBe(
      ErrorCode.NOT_FOUND,
    );
  });

  it('creditIfReady: a phone already used on another account makes it refused', async () => {
    usedHash = { id: 'other' };
    await expect(
      service.creditIfReady(db as unknown as Prisma.TransactionClient, 'u1', NOW),
    ).resolves.toBe('refused');
    expect(db.codeSignup.update).toHaveBeenCalledWith({
      where: { id: 'su1' },
      data: { status: 'refused' },
    });
    expect(db.coinTransaction.create).not.toHaveBeenCalled();
  });

  it('creditIfReady: nothing waiting, or still no phone', async () => {
    waiting = [];
    await expect(
      service.creditIfReady(db as unknown as Prisma.TransactionClient, 'u1', NOW),
    ).resolves.toBeNull();
    waiting = [{ id: 'su1', code_id: 'code1' }];
    user = { ...user, phone: null, phoneVerifiedAt: null };
    await expect(
      service.creditIfReady(db as unknown as Prisma.TransactionClient, 'u1', NOW),
    ).resolves.toBe('waiting');
  });
});

describe('coins ledger (CR-09)', () => {
  const tx = {
    $queryRaw: jest.fn(),
    user: { update: jest.fn() },
    coinTransaction: { create: jest.fn() },
  };
  const move = (amount: number) =>
    moveCoins(tx as unknown as Prisma.TransactionClient, {
      userId: 'u1',
      amount,
      reason: amount > 0 ? 'signup_bonus' : 'voided',
      refId: null,
      description: 'x',
    });

  beforeEach(() => jest.clearAllMocks());

  it('a debit takes at most what is there: never below 0', async () => {
    tx.$queryRaw.mockResolvedValue([{ coin_balance: 4 }]);
    await expect(move(-10)).resolves.toBe(4);
    expect(tx.user.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { coinBalance: 0 } });
    expect(tx.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ amount: -4, balanceAfter: 0 }) as unknown,
    });
  });

  it('nothing to take back writes nothing', async () => {
    tx.$queryRaw.mockResolvedValue([{ coin_balance: 0 }]);
    await expect(move(-10)).resolves.toBe(0);
    expect(tx.coinTransaction.create).not.toHaveBeenCalled();
  });

  it('the phone hash is keyed: same phone, same secret → same hash; other secret → other', () => {
    expect(phoneHash('a', '+919000000002')).toBe(phoneHash('a', '+919000000002'));
    expect(phoneHash('a', '+919000000002')).not.toBe(phoneHash('b', '+919000000002'));
  });
});
