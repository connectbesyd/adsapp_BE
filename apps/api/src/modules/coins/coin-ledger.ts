import { createHmac } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client';

type Tx = Prisma.TransactionClient;
type Reason = 'signup_bonus' | 'voided' | 'admin_adjustment';

/**
 * The only writer of coins (CR-09): adds a ledger row and moves
 * User.coinBalance in the caller's transaction. A debit takes at most what is
 * there, so the balance never goes below 0 (DB check users_coin_balance_chk).
 * Returns the coins actually moved (≥ 0).
 */
export async function moveCoins(
  tx: Tx,
  input: {
    userId: string;
    amount: number;
    reason: Reason;
    refId: string | null;
    description: string;
  },
): Promise<number> {
  const [user] = await tx.$queryRaw<{ coin_balance: number }[]>`
    SELECT coin_balance FROM users WHERE id = ${input.userId}::uuid FOR UPDATE`;
  if (!user) return 0;
  const before = Number(user.coin_balance);
  const delta = input.amount >= 0 ? input.amount : -Math.min(-input.amount, before);
  if (delta === 0) return 0;
  const after = before + delta;
  await tx.user.update({ where: { id: input.userId }, data: { coinBalance: after } });
  await tx.coinTransaction.create({
    data: {
      userId: input.userId,
      amount: delta,
      reason: input.reason,
      refId: input.refId,
      description: input.description,
      balanceAfter: after,
    },
  });
  return Math.abs(delta);
}

/**
 * Many debits at once, for voiding a code's sign-ups (CR-17). The same rules
 * as `moveCoins` (a debit takes at most what is there, one ledger row per
 * debit) in three statements whatever the number of users, instead of three
 * per user, so voiding a big fraudulent code can't outgrow its transaction.
 * Returns the coins actually taken back (≥ 0).
 */
export async function takeBackCoins(
  tx: Tx,
  debits: { userId: string; coins: number; refId: string | null }[],
  reason: Exclude<Reason, 'signup_bonus'>,
  description: string,
): Promise<number> {
  const wanted = debits.filter((d) => d.coins > 0);
  if (wanted.length === 0) return 0;
  const ids = [...new Set(wanted.map((d) => d.userId))].sort();
  // Every user locked at once, in id order, so two voids can't deadlock.
  const rows = await tx.$queryRaw<{ id: string; coin_balance: number }[]>`
    SELECT id, coin_balance FROM users WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
  const balance = new Map(rows.map((r) => [r.id, Number(r.coin_balance)]));

  const ledger: Prisma.CoinTransactionCreateManyInput[] = [];
  for (const d of wanted) {
    const before = balance.get(d.userId);
    if (before === undefined) continue; // account gone
    const take = Math.min(d.coins, before);
    if (take === 0) continue;
    balance.set(d.userId, before - take);
    ledger.push({
      userId: d.userId,
      amount: -take,
      reason,
      refId: d.refId,
      description,
      balanceAfter: before - take,
    });
  }
  if (ledger.length === 0) return 0;

  const changed = [...new Set(ledger.map((l) => l.userId))];
  await tx.$executeRaw`
    UPDATE users u SET coin_balance = v.balance, updated_at = now()
    FROM unnest(${changed}::uuid[], ${changed.map((id) => balance.get(id)!)}::int[]) AS v(id, balance)
    WHERE u.id = v.id`;
  await tx.coinTransaction.createMany({ data: ledger });
  return ledger.reduce((sum, l) => sum - l.amount, 0);
}

/** HMAC-SHA256 of a phone number: one sign-up bonus per phone, ever (CR-08). */
export function phoneHash(secret: string, phone: string): string {
  return createHmac('sha256', secret).update(phone.trim()).digest('hex');
}
