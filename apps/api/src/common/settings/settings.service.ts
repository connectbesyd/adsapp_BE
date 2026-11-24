import { Injectable } from '@nestjs/common';
import {
  PLATFORM_SETTING_DEFAULTS,
  type PlatformSettings,
  platformSettingsSchema,
  type updatePlatformSettingsSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { logActivity } from '../activity-log/activity-log';

type Update = z.output<typeof updatePlatformSettingsSchema>;
type Db = Pick<PrismaService, 'setting' | '$queryRaw'> | Prisma.TransactionClient;

const PREFIX = 'platform.';
const KEYS = Object.keys(PLATFORM_SETTING_DEFAULTS) as (keyof PlatformSettings)[];

/**
 * Admin-editable platform settings (A-09): Delivery add-on and banner slot
 * prices, the renewal grace period and the daily follower-notification cap.
 * Stored one row per key (`platform.<key>`); a missing or invalid row falls
 * back to the default, so the app works before anyone edits them.
 */
@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(db: Db = this.prisma): Promise<PlatformSettings> {
    const rows = await db.setting.findMany({ where: { key: { in: KEYS.map((k) => PREFIX + k) } } });
    const stored = Object.fromEntries(rows.map((r) => [r.key.slice(PREFIX.length), r.value]));
    const merged: Record<string, unknown> = { ...PLATFORM_SETTING_DEFAULTS };
    for (const key of KEYS) {
      const one = platformSettingsSchema.shape[key].safeParse(stored[key]);
      if (one.success) merged[key] = one.data;
    }
    return platformSettingsSchema.parse(merged);
  }

  /** Super admin only (checked by the controller); logged with old and new values. */
  async update(actorId: string, input: Update, ip: string | null): Promise<PlatformSettings> {
    return this.prisma.$transaction(async (tx) => {
      const before = await this.get(tx);
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined) continue;
        await tx.setting.upsert({
          where: { key: PREFIX + key },
          update: { value, updatedById: actorId },
          create: { key: PREFIX + key, value, updatedById: actorId },
        });
      }
      const after = await this.get(tx);
      await logActivity(tx, {
        actorId,
        action: 'settings.update',
        targetType: 'settings',
        targetId: 'platform',
        before: changed(before, input),
        after: changed(after, input),
        ip,
      });
      return after;
    });
  }

  /** A JSON value under a key (internal state, e.g. the add-on's Razorpay plan). */
  async read<T>(key: string, db: Db = this.prisma): Promise<T | null> {
    const row = await db.setting.findUnique({ where: { key } });
    return (row?.value as T | undefined) ?? null;
  }

  async write(key: string, value: Prisma.InputJsonValue, db: Db = this.prisma): Promise<void> {
    await db.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
  }

  /**
   * Next number in a gap-free counter (e.g. GST invoices per financial year).
   * Call inside the transaction that uses it: the row lock serialises
   * parallel callers and a rollback gives the number back.
   */
  async nextInSequence(db: Db, key: string): Promise<number> {
    const [row] = await db.$queryRaw<{ n: bigint }[]>`
      INSERT INTO settings (key, value, updated_at) VALUES (${key}, '1'::jsonb, now())
      ON CONFLICT (key) DO UPDATE
        SET value = to_jsonb((settings.value #>> '{}')::bigint + 1), updated_at = now()
      RETURNING (value #>> '{}')::bigint AS n`;
    return Number(row!.n);
  }
}

function changed(all: PlatformSettings, input: Update): Prisma.InputJsonObject {
  return Object.fromEntries(Object.keys(input).map((k) => [k, all[k as keyof PlatformSettings]]));
}
