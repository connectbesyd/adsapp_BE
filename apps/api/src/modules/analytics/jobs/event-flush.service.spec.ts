import type Redis from 'ioredis';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { EVENT_BUFFER_KEY } from '../events.service';
import { EventFlushService, FLUSH_BUDGET_MS } from './event-flush.service';

const SHOP = '01a1f50f-f2a4-719c-ab48-014086b51482';
const event = (i: number) =>
  JSON.stringify({ s: SHOP, t: 'visit', a: `u${i}`, r: null, at: '2026-12-07T08:00:00.000Z' });

function setup(buffered: number) {
  const list = Array.from({ length: buffered }, (_, i) => event(i));
  const redis = {
    lpop: jest.fn((_k: string, n: number) => Promise.resolve(list.splice(0, n))),
    rpush: jest.fn((_k: string, ...v: string[]) => Promise.resolve(list.push(...v))),
    llen: jest.fn(() => Promise.resolve(list.length)),
  };
  const prisma = {
    $executeRaw: jest.fn((_s: unknown, shops: string[]) => Promise.resolve(shops.length)),
  };
  const service = new EventFlushService(
    prisma as unknown as PrismaService,
    redis as unknown as Redis,
  );
  return { list, redis, prisma, service };
}

describe('EventFlushService (rule 9)', () => {
  it('drains a backlog of more than 20 batches in one run', async () => {
    const { list, service, prisma } = setup(45_500);
    await expect(service.flush()).resolves.toBe(45_500);
    expect(list).toHaveLength(0);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(46);
  });

  it('stops at the time budget and leaves the rest for the next run', async () => {
    const { list, service, redis } = setup(5_000);
    let t = 0;
    const clock = () => {
      const v = t;
      t += FLUSH_BUDGET_MS / 2; // each check takes half the budget
      return v;
    };
    await expect(service.flush(clock)).resolves.toBe(1_000);
    expect(list).toHaveLength(4_000);
    expect(redis.llen).toHaveBeenCalledWith(EVENT_BUFFER_KEY);
  });

  it('a failed insert puts the batch back and fails the job', async () => {
    const { list, service, prisma } = setup(10);
    prisma.$executeRaw.mockRejectedValueOnce(new Error('db down'));
    await expect(service.flush()).rejects.toThrow('db down');
    expect(list).toHaveLength(10);
  });

  it('bad entries are dropped', async () => {
    const { list, service } = setup(0);
    list.push('not json', JSON.stringify({ s: SHOP, t: 'share', a: 'x', at: 'now' }), event(1));
    await expect(service.flush()).resolves.toBe(1);
  });
});
