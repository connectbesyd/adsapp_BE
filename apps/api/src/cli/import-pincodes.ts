// Loads India Post's "All India Pincode Directory" (CSV from data.gov.in) into
// `pincodes`, one row per pincode (decided 7 Dec 2026: places by pincode).
//
//   pnpm --filter api pincodes:import /path/to/pincode-directory.csv
//   … /path/to/one-state.csv --partial      (a smaller file on purpose, e.g. one state)
//   In the production image: node dist/cli/import-pincodes.js /path/to/file.csv
//
// Safe to run again: existing pincodes are updated, none are deleted (shops
// keep theirs). The worker rebuilds the places within the hour (or at its
// next start).

import { createReadStream } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { PrismaPg } from '@prisma/adapter-pg';
import { config as loadEnv } from 'dotenv';
import { PrismaClient } from '../generated/prisma/client';
import {
  columnIndex,
  parseCsvLine,
  PincodeCollector,
  type PincodeRow,
} from '../modules/places/pincode-import';

loadEnv({ path: path.resolve(process.cwd(), '.env'), quiet: true });
loadEnv({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

const BATCH = 2000;

async function readFile(file: string): Promise<{ rows: PincodeRow[]; skipped: number }> {
  const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let collector: PincodeCollector | null = null;
  for await (const raw of lines) {
    const line = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw; // byte-order mark
    if (!line.trim()) continue;
    const fields = parseCsvLine(line);
    if (!collector) collector = new PincodeCollector(columnIndex(fields));
    else collector.add(fields);
  }
  if (!collector) throw new Error('The file is empty.');
  return { rows: collector.rows(), skipped: collector.skipped };
}

async function save(prisma: PrismaClient, rows: PincodeRow[]): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const part = rows.slice(i, i + BATCH);
    await prisma.$executeRaw`
      INSERT INTO pincodes (pincode, name, district, state, centre, updated_at)
      SELECT v.pincode, v.name, v.district, v.state,
             CASE WHEN v.lat IS NULL THEN NULL
                  ELSE ST_SetSRID(ST_MakePoint(v.lng, v.lat), 4326)::geography END,
             now()
      FROM unnest(${part.map((r) => r.pincode)}::text[], ${part.map((r) => r.name)}::text[],
                  ${part.map((r) => r.district)}::text[], ${part.map((r) => r.state)}::text[],
                  ${part.map((r) => r.lat)}::float8[], ${part.map((r) => r.lng)}::float8[])
        AS v(pincode, name, district, state, lat, lng)
      ON CONFLICT (pincode) DO UPDATE SET
        name = EXCLUDED.name, district = EXCLUDED.district, state = EXCLUDED.state,
        centre = COALESCE(EXCLUDED.centre, pincodes.centre), updated_at = now()`;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) throw new Error('Usage: pincodes:import <path to the India Post CSV> [--partial]');
  const { rows, skipped } = await readFile(path.resolve(file));
  // The whole directory has about 19,000 pincodes; far fewer means the wrong file.
  if (rows.length < 10_000 && !args.includes('--partial')) {
    throw new Error(
      `Only ${rows.length} pincodes found: this doesn't look like the full India Post directory. Nothing saved. Add --partial if that is intended.`,
    );
  }
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    await save(prisma, rows);
    const total = await prisma.pincode.count();
    const located = rows.filter((r) => r.lat !== null).length;
    console.log(
      `[pincodes] ${rows.length} pincodes saved (${located} with a position), ${skipped} rows skipped; ${total} in the table.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
