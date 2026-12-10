import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../infra/prisma/prisma.service';

/** This month and the next 3 always have a table, so inserts never find none. */
export const MONTHS_AHEAD = 3;
/**
 * Raw events are kept at least this long; a month goes once all of it is
 * older, so 60 to ~91 days are kept (audit LIM-12; was 90, then 35; 60 chosen
 * for the Kerala launch on 10 Dec 2026, look again before all-India). The rollup reads
 * at most 7 days back and the charts read only the daily totals.
 */
export const KEEP_DAYS = 60;

const DAY = 86_400_000;
const NAME = /^shop_events_(\d{4})_(\d{2})$/;

/** First moment (UTC) of the month `offset` months after the one holding `date`. */
export function monthStart(date: Date, offset = 0): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
}

/** `shop_events_2026_11` for November 2026. */
export function partitionName(month: Date): string {
  const mm = String(month.getUTCMonth() + 1).padStart(2, '0');
  return `shop_events_${month.getUTCFullYear()}_${mm}`;
}

/** The month a table holds, read from its name; null for tables not named by us. */
export function partitionMonth(name: string): Date | null {
  const m = NAME.exec(name);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)) : null;
}

/**
 * Raw analytics events live in one table per UTC month behind `shop_events`
 * (migration 20261127120000). `ensure` creates this month and the next three;
 * `dropOld` drops every month whose last moment is more than KEEP_DAYS (60)
 * days ago, so 60 to ~91 days of raw events are kept. Dropping a month is instant and frees
 * the disk at once, unlike deleting rows. The charts read the daily totals,
 * which are never dropped.
 *
 * DDL can't take bind parameters, so these statements are built as strings:
 * names and bounds come only from the clock or from the catalog, and every
 * name must match NAME before it is used.
 */
@Injectable()
export class EventPartitionsService {
  private readonly logger = new Logger(EventPartitionsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async ensure(now = new Date()): Promise<string[]> {
    const existing = new Set(await this.list());
    const created: string[] = [];
    for (let i = 0; i <= MONTHS_AHEAD; i++) {
      const from = monthStart(now, i);
      const name = checked(partitionName(from));
      if (existing.has(name)) continue;
      await this.prisma.$executeRawUnsafe(
        `CREATE TABLE IF NOT EXISTS "${name}" PARTITION OF "shop_events" ` +
          `FOR VALUES FROM ('${from.toISOString()}') TO ('${monthStart(now, i + 1).toISOString()}')`,
      );
      created.push(name);
    }
    if (created.length > 0) this.logger.log(`Event tables created: ${created.join(', ')}`);
    return created;
  }

  async dropOld(now = new Date()): Promise<string[]> {
    const cutoff = now.getTime() - KEEP_DAYS * DAY;
    const dropped: string[] = [];
    for (const name of await this.list()) {
      const month = partitionMonth(name);
      if (!month || monthStart(month, 1).getTime() > cutoff) continue;
      await this.prisma.$executeRawUnsafe(`DROP TABLE IF EXISTS "${checked(name)}"`);
      dropped.push(name);
    }
    if (dropped.length > 0) this.logger.log(`Event tables dropped: ${dropped.join(', ')}`);
    return dropped;
  }

  /** Tables attached to shop_events, oldest first. */
  private async list(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'shop_events'::regclass
      ORDER BY c.relname`;
    return rows.map((r) => r.name);
  }
}

function checked(name: string): string {
  if (!NAME.test(name)) throw new Error(`Unexpected event table name: ${name}`);
  return name;
}
