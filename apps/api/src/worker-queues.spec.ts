import { parseWorkerQueues, WORKER_GROUPS } from './worker-queues';

describe('parseWorkerQueues (LIM-8, LIM-17)', () => {
  it('runs every queue by default', () => {
    expect(parseWorkerQueues('all')).toEqual([...WORKER_GROUPS]);
    expect(parseWorkerQueues('')).toEqual([...WORKER_GROUPS]);
  });

  it('runs only the listed queues', () => {
    expect(parseWorkerQueues('media')).toEqual(['media']);
    expect(parseWorkerQueues(' Notifications , media ')).toEqual(['notifications', 'media']);
  });

  it('runs all but the excluded queues', () => {
    const groups = parseWorkerQueues('all,-media,-notifications');
    expect(groups).not.toContain('media');
    expect(groups).not.toContain('notifications');
    expect(groups).toContain('analytics');
  });

  it('refuses unknown names and an empty result', () => {
    expect(() => parseWorkerQueues('all,-medai')).toThrow(/unknown queue "medai"/);
    expect(() => parseWorkerQueues('-media')).toThrow(/no queue/);
  });
});
