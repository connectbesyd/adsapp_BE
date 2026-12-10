import type { PrismaService } from '../../../infra/prisma/prisma.service';
import {
  EventPartitionsService,
  monthStart,
  partitionMonth,
  partitionName,
} from './event-partitions.service';

describe('event table names and months', () => {
  it('names a month shop_events_YYYY_MM and reads it back', () => {
    const nov = new Date('2026-11-01T00:00:00Z');
    expect(partitionName(nov)).toBe('shop_events_2026_11');
    expect(partitionMonth('shop_events_2026_11')).toEqual(nov);
    expect(partitionMonth('shop_events_default')).toBeNull();
    expect(partitionMonth('shop_events_2026_11; DROP TABLE shops')).toBeNull();
  });

  it('uses UTC months and rolls over the year', () => {
    // 05:00 IST on 1 Dec is still 30 Nov in UTC.
    expect(monthStart(new Date('2026-11-30T23:30:00Z'))).toEqual(new Date('2026-11-01T00:00:00Z'));
    expect(monthStart(new Date('2026-11-15T10:00:00Z'), 2)).toEqual(
      new Date('2027-01-01T00:00:00Z'),
    );
  });
});

describe('EventPartitionsService', () => {
  const prisma = {
    $queryRaw: jest.fn(),
    $executeRawUnsafe: jest.fn().mockResolvedValue(0),
  };
  const service = new EventPartitionsService(prisma as unknown as PrismaService);
  const now = new Date('2026-11-27T21:30:00Z');
  const tables = (...names: string[]) =>
    prisma.$queryRaw.mockResolvedValue(names.map((name) => ({ name })));
  const sql = () =>
    (prisma.$executeRawUnsafe.mock.calls as [string][]).map(([statement]) => statement);

  beforeEach(() => prisma.$executeRawUnsafe.mockClear());

  it('creates this month and the next 3 when missing, with UTC month bounds', async () => {
    tables('shop_events_2026_11', 'shop_events_2026_12');
    await expect(service.ensure(now)).resolves.toEqual([
      'shop_events_2027_01',
      'shop_events_2027_02',
    ]);
    expect(sql()).toEqual([
      `CREATE TABLE IF NOT EXISTS "shop_events_2027_01" PARTITION OF "shop_events" FOR VALUES FROM ('2027-01-01T00:00:00.000Z') TO ('2027-02-01T00:00:00.000Z')`,
      `CREATE TABLE IF NOT EXISTS "shop_events_2027_02" PARTITION OF "shop_events" FOR VALUES FROM ('2027-02-01T00:00:00.000Z') TO ('2027-03-01T00:00:00.000Z')`,
    ]);
  });

  it('does nothing when every month is there', async () => {
    tables(
      'shop_events_2026_11',
      'shop_events_2026_12',
      'shop_events_2027_01',
      'shop_events_2027_02',
    );
    await expect(service.ensure(now)).resolves.toEqual([]);
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it('drops a month only once all of it is more than 60 days old (LIM-12)', async () => {
    // 60 days before 27 Nov 2026 21:30 UTC is 28 Sep: August has fully passed, September hasn't.
    tables(
      'shop_events_2026_08',
      'shop_events_2026_09',
      'shop_events_2026_10',
      'shop_events_2026_11',
      'shop_events_default',
    );
    await expect(service.dropOld(now)).resolves.toEqual(['shop_events_2026_08']);
    expect(sql()).toEqual(['DROP TABLE IF EXISTS "shop_events_2026_08"']);
  });

  it('drops October once 31 December has come (60 days after it ended)', async () => {
    tables('shop_events_2026_10', 'shop_events_2026_11');
    // Oct ends 1 Nov 00:00 UTC; + 60 days = 31 Dec 00:00 UTC.
    await expect(service.dropOld(new Date('2026-12-30T23:59:00Z'))).resolves.toEqual([]);
    await expect(service.dropOld(new Date('2026-12-31T00:00:00Z'))).resolves.toEqual([
      'shop_events_2026_10',
    ]);
  });
});
