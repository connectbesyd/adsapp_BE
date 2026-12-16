import type { SettingsService } from '../../common/settings/settings.service';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { NotifierService } from '../notifications/notifier.service';
import { takeBackCoins } from './coin-ledger';
import { CoinsAdminService } from './coins-admin.service';

jest.mock('./coin-ledger', () => ({ takeBackCoins: jest.fn() }));

describe('CoinsAdminService.voidSignups (CR-17)', () => {
  const signups = [
    { id: 's1', userId: 'u1', coins: 50, status: 'credited' },
    { id: 's2', userId: 'u2', coins: 50, status: 'credited' },
    { id: 's3', userId: 'u3', coins: 0, status: 'waiting_for_phone' },
    { id: 's4', userId: null, coins: 50, status: 'credited' }, // account deleted
  ];
  const tx = {
    codeSignup: {
      findMany: jest.fn().mockResolvedValue(signups),
      updateMany: jest.fn(),
    },
    creatorCode: { update: jest.fn() },
    activityLog: { create: jest.fn() },
  };
  const prisma = {
    creatorCode: { findUnique: jest.fn().mockResolvedValue({ id: 'code1' }) },
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const notifier = { notify: jest.fn() };
  const service = new CoinsAdminService(
    prisma as unknown as PrismaService,
    {} as SettingsService,
    notifier as unknown as NotifierService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    (takeBackCoins as jest.Mock).mockResolvedValue(80);
  });

  it('takes back every credited bonus in one call, voids all, tells the accounts', async () => {
    const out = await service.voidSignups(
      'm1',
      'code1',
      { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z', reason: 'Fake accounts' },
      null,
    );
    expect(out).toEqual({ voided: 4, coinsTakenBack: 80 });
    expect(takeBackCoins).toHaveBeenCalledTimes(1);
    expect(takeBackCoins).toHaveBeenCalledWith(
      tx,
      [
        { userId: 'u1', coins: 50, refId: 's1' },
        { userId: 'u2', coins: 50, refId: 's2' },
      ],
      'voided',
      'Creator-code bonus taken back by Adsapp: Fake accounts',
    );
    expect(tx.codeSignup.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ['s1', 's2', 's3', 's4'] } } }),
    );
    expect(tx.creatorCode.update).toHaveBeenCalledWith({
      where: { id: 'code1' },
      data: { signupCount: { decrement: 3 } },
    });
    const [[sent]] = notifier.notify.mock.calls as [[{ userId: string }[]]];
    expect(sent.map((n) => n.userId)).toEqual(['u1', 'u2']);
  });
});
