import type { Prisma } from '../../generated/prisma/client';
import { takeBackCoins } from './coin-ledger';

type Ledger = { data: Prisma.CoinTransactionCreateManyInput[] };

/** A transaction whose users table holds these balances. */
function txWith(balances: Record<string, number>) {
  const tx = {
    $queryRaw: jest.fn((_sql: TemplateStringsArray, ids: string[]) =>
      Promise.resolve(
        ids.filter((id) => id in balances).map((id) => ({ id, coin_balance: balances[id] })),
      ),
    ),
    $executeRaw: jest.fn().mockResolvedValue(1),
    coinTransaction: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    user: { update: jest.fn() },
  };
  return tx;
}
const run = (tx: ReturnType<typeof txWith>, debits: Parameters<typeof takeBackCoins>[1]) =>
  takeBackCoins(tx as unknown as Prisma.TransactionClient, debits, 'voided', 'Fraud');

describe('takeBackCoins (CR-09, CR-17)', () => {
  it('three statements for any number of accounts, never one set per account', async () => {
    const balances = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`u${i}`, 50]));
    const tx = txWith(balances);
    const debits = Object.keys(balances).map((userId, i) => ({ userId, coins: 50, refId: `s${i}` }));
    await expect(run(tx, debits)).resolves.toBe(25_000);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1); // lock every account
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1); // new balances
    expect(tx.coinTransaction.createMany).toHaveBeenCalledTimes(1); // ledger rows
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(argOf(tx).data).toHaveLength(500);
  });

  it('never below 0: takes only what the account still has, with a ledger row each', async () => {
    const tx = txWith({ rich: 100, spent: 20 });
    await expect(
      run(tx, [
        { userId: 'rich', coins: 50, refId: 's1' },
        { userId: 'spent', coins: 50, refId: 's2' },
      ]),
    ).resolves.toBe(70);
    expect(argOf(tx).data).toEqual([
      expect.objectContaining({ userId: 'rich', amount: -50, balanceAfter: 50, refId: 's1' }),
      expect.objectContaining({ userId: 'spent', amount: -20, balanceAfter: 0, refId: 's2' }),
    ]);
    const [, ids, newBalances] = tx.$executeRaw.mock.calls[0] as [unknown, string[], number[]];
    expect(ids).toEqual(['rich', 'spent']);
    expect(newBalances).toEqual([50, 0]);
  });

  it('two debits of one account come off one after the other', async () => {
    const tx = txWith({ u1: 60 });
    await expect(
      run(tx, [
        { userId: 'u1', coins: 50, refId: 's1' },
        { userId: 'u1', coins: 50, refId: 's2' },
      ]),
    ).resolves.toBe(60);
    expect(argOf(tx).data.map((l) => [l.amount, l.balanceAfter])).toEqual([
      [-50, 10],
      [-10, 0],
    ]);
  });

  it('nothing to take (no coins left, account gone, 0-coin sign-ups): writes nothing', async () => {
    const tx = txWith({ empty: 0 });
    await expect(
      run(tx, [
        { userId: 'empty', coins: 50, refId: 's1' },
        { userId: 'gone', coins: 50, refId: 's2' },
        { userId: 'x', coins: 0, refId: 's3' },
      ]),
    ).resolves.toBe(0);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.coinTransaction.createMany).not.toHaveBeenCalled();
    await expect(run(txWith({}), [])).resolves.toBe(0);
  });

  it('locks accounts in id order (no deadlock between two voids) as a bound parameter', async () => {
    const tx = txWith({ a: 5, b: 5, c: 5 });
    await run(tx, [
      { userId: 'c', coins: 1, refId: null },
      { userId: 'a', coins: 1, refId: null },
      { userId: 'b', coins: 1, refId: null },
    ]);
    const [sql, ids] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray, string[]];
    expect(ids).toEqual(['a', 'b', 'c']);
    expect(sql.join('?')).toContain('FOR UPDATE');
  });
});

function argOf(tx: ReturnType<typeof txWith>): Ledger {
  return (tx.coinTransaction.createMany.mock.calls[0] as [Ledger])[0];
}
