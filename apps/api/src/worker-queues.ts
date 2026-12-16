import type { QueueName } from '@adsapp/shared';

/**
 * Queue groups a worker process can run. A group is one worker module; the
 * `analytics` group also runs the `rollup` queue.
 */
export const WORKER_GROUPS = [
  'shops',
  'notifications',
  'analytics',
  'billing',
  'maintenance',
  'appointments',
  'creators',
  'whatsapp',
  'media',
] as const satisfies readonly QueueName[];
export type WorkerGroup = (typeof WORKER_GROUPS)[number];

/**
 * `WORKER_QUEUES`: `all`, a list (`media,notifications`) or `all` minus some
 * (`all,-media`). Unknown names are refused, so a typo never leaves a queue
 * without a worker unnoticed.
 */
export function parseWorkerQueues(value: string): WorkerGroup[] {
  const parts = value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const known = new Set<string>(WORKER_GROUPS);
  const chosen = new Set<WorkerGroup>();
  for (const part of parts.length > 0 ? parts : ['all']) {
    const name = part.replace(/^-/, '');
    if (name !== 'all' && !known.has(name)) {
      throw new Error(
        `WORKER_QUEUES: unknown queue "${name}" (use all or: ${WORKER_GROUPS.join(', ')})`,
      );
    }
    const names = name === 'all' ? WORKER_GROUPS : [name as WorkerGroup];
    for (const n of names) {
      if (part.startsWith('-')) chosen.delete(n);
      else chosen.add(n);
    }
  }
  if (chosen.size === 0) throw new Error('WORKER_QUEUES leaves this worker with no queue');
  return WORKER_GROUPS.filter((g) => chosen.has(g));
}
