import type { DiscoveryService } from '@nestjs/core';
import type { Job } from 'bullmq';
import type Redis from 'ioredis';
import type { AlertService } from '../alerts/alerts.module';
import { JobFailureAlerts } from './job-failure-alerts';

describe('JobFailureAlerts (LIM-11)', () => {
  const store = new Map<string, number>();
  const redis = {
    incr: jest.fn((k: string) => {
      store.set(k, (store.get(k) ?? 0) + 1);
      return Promise.resolve(store.get(k)!);
    }),
    expire: jest.fn(() => Promise.resolve(1)),
    getdel: jest.fn((k: string) => {
      const v = store.get(k);
      store.delete(k);
      return Promise.resolve(v === undefined ? null : String(v));
    }),
  };
  const alerts = { send: jest.fn(() => Promise.resolve()) };
  const service = new JobFailureAlerts(
    {} as DiscoveryService,
    redis as unknown as Redis,
    alerts as unknown as AlertService,
  );
  const scheduled = (final = true) =>
    ({
      name: 'analytics.rollup',
      repeatJobKey: 'analytics-rollup',
      finishedOn: final ? Date.now() : undefined,
    }) as unknown as Job;
  const boom = new Error('canceling statement due to statement timeout');

  beforeEach(() => {
    store.clear();
    alerts.send.mockClear();
  });

  it('alerts on the 2nd failed run in a row, not the 1st', async () => {
    await service.failed('rollup', scheduled(), boom);
    expect(alerts.send).not.toHaveBeenCalled();
    await service.failed('rollup', scheduled(), boom);
    expect(alerts.send).toHaveBeenCalledWith(
      expect.stringMatching(/rollup\/analytics\.rollup failed 2 times/),
    );
    await service.failed('rollup', scheduled(), boom);
    expect(alerts.send).toHaveBeenCalledTimes(1);
  });

  it('a success clears the count and says it works again', async () => {
    await service.failed('rollup', scheduled(), boom);
    await service.failed('rollup', scheduled(), boom);
    await service.completed('rollup', scheduled());
    expect(alerts.send).toHaveBeenLastCalledWith(expect.stringMatching(/works again after 2/));
    await service.failed('rollup', scheduled(), boom);
    expect(alerts.send).toHaveBeenCalledTimes(2);
  });

  it('ignores tries BullMQ will repeat and jobs that are not scheduled', async () => {
    await service.failed('rollup', scheduled(false), boom);
    await service.failed('rollup', scheduled(false), boom);
    const oneOff = { name: 'media.process', finishedOn: Date.now() } as unknown as Job;
    await service.failed('media', oneOff, boom);
    await service.failed('media', oneOff, boom);
    expect(redis.incr).not.toHaveBeenCalledWith(expect.stringContaining('media'));
    expect(alerts.send).not.toHaveBeenCalled();
  });
});
