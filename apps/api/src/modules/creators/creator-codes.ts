import { randomInt } from 'node:crypto';
import { codeDayLetter, formatCreatorCode, normaliseCreatorCode } from '@adsapp/shared';
import type { Prisma } from '../../generated/prisma/client';

type Tx = Prisma.TransactionClient;

/**
 * A free number for a name part and day letter: random 10–99, or 100–999 once
 * every two-digit number is taken (CR-06). `pick` is injectable for tests.
 */
export function freeNumber(
  taken: ReadonlySet<number>,
  pick: (min: number, maxExclusive: number) => number = randomInt,
): number {
  for (const [min, max] of [
    [10, 100],
    [100, 1000],
  ] as const) {
    const free: number[] = [];
    for (let n = min; n < max; n++) if (!taken.has(n)) free.push(n);
    if (free.length > 0) return free[pick(0, free.length)]!;
  }
  throw new Error('No creator code number left for this name and day letter');
}

/**
 * Makes the creator's code, e.g. ADHI-25-W: the name part, a random free
 * number and the first letter of the approval's weekday in India time.
 * A lock per name part and letter keeps two approvals from taking one number.
 */
export async function issueCreatorCode(
  tx: Tx,
  creatorId: string,
  namePart: string,
  at: Date,
): Promise<{ id: string; code: string }> {
  const dayLetter = codeDayLetter(at);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`creator-code:${namePart}:${dayLetter}`}, 0))`;
  const used = await tx.creatorCode.findMany({
    where: { namePart, dayLetter },
    select: { number: true },
  });
  const number = freeNumber(new Set(used.map((u) => u.number)));
  const code = formatCreatorCode(namePart, number, dayLetter);
  return tx.creatorCode.create({
    data: { creatorId, code, codeKey: normaliseCreatorCode(code), namePart, number, dayLetter },
    select: { id: true, code: true },
  });
}
