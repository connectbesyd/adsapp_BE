import type { Prisma } from '../../generated/prisma/client';

type Db = { activityLog: Pick<Prisma.TransactionClient['activityLog'], 'create'> };

export interface ActivityEntry {
  /** Null for the server script and system jobs. */
  actorId: string | null;
  /** e.g. "admin.invite", "shop.pause". */
  action: string;
  targetType: string;
  targetId: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  ip?: string | null;
}

/**
 * Writes one activity-log row (rule 10, A-16). Pass the transaction client so
 * the log commits or rolls back together with the change it describes.
 */
export async function logActivity(db: Db, entry: ActivityEntry): Promise<void> {
  await db.activityLog.create({ data: { ...entry, ip: entry.ip ?? null } });
}
