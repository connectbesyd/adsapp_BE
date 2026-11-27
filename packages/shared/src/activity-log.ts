import { z } from 'zod';

/**
 * Activity log (A-16, rule 10): who did what, when, with before and after
 * values. Read-only through the API; entries are written by `logActivity`.
 * What a caller sees depends on their role: super admin and admin see all,
 * a manager sees their own and the roles below them, support sees their own.
 */

export const ACTIVITY_LOG_PAGE_SIZE = { DEFAULT: 50, MAX: 100 } as const;

export const activityLogQuerySchema = z
  .object({
    /** Only actions by this admin. */
    actorId: z.uuid().optional(),
    /** Starts with, e.g. "admin." for every admin action or "shop.pause" for one. */
    action: z.string().trim().min(1).max(80).optional(),
    targetType: z.string().trim().min(1).max(40).optional(),
    targetId: z.string().trim().min(1).max(64).optional(),
    /** From and to are inclusive (ISO date-time). */
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    /** `nextCursor` of the previous page; leave out for the newest entries. */
    cursor: z
      .string()
      .regex(/^\d{1,18}$/, 'Invalid cursor')
      .optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ACTIVITY_LOG_PAGE_SIZE.MAX)
      .default(ACTIVITY_LOG_PAGE_SIZE.DEFAULT),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: '"from" must be before "to"',
    path: ['from'],
  });
export type ActivityLogQuery = z.input<typeof activityLogQuerySchema>;

export const activityLogEntrySchema = z.object({
  id: z.string(),
  createdAt: z.iso.datetime(),
  /** e.g. "admin.invite", "admin.login". */
  action: z.string(),
  /** Null for the server script and system jobs. */
  actor: z
    .object({
      id: z.string(),
      name: z.string().nullable(),
      email: z.string().nullable(),
      role: z.string(),
    })
    .nullable(),
  targetType: z.string(),
  targetId: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  ip: z.string().nullable(),
});
export type ActivityLogEntry = z.infer<typeof activityLogEntrySchema>;

export const activityLogPageSchema = z.object({
  entries: z.array(activityLogEntrySchema),
  /** Pass as `cursor` for the next (older) page; null on the last page. */
  nextCursor: z.string().nullable(),
});
export type ActivityLogPage = z.infer<typeof activityLogPageSchema>;
