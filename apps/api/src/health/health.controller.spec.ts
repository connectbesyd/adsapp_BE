import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import { PrismaService } from '../infra/prisma/prisma.service';
import { REDIS } from '../infra/redis/redis.module';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  const prisma = { $queryRaw: jest.fn() };
  const redis = { ping: jest.fn() };
  const status = jest.fn();
  const res = { status } as unknown as Response;
  let controller: HealthController;

  beforeEach(async () => {
    jest.resetAllMocks();
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: PrismaService, useValue: prisma },
        { provide: REDIS, useValue: redis },
      ],
    }).compile();
    controller = moduleRef.get(HealthController);
  });

  it('reports ok when the database and Valkey respond', async () => {
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    redis.ping.mockResolvedValue('PONG');

    await expect(controller.check(res)).resolves.toEqual({ status: 'ok', db: 'up', valkey: 'up' });
    expect(status).toHaveBeenCalledWith(200);
  });

  it('reports 503 when a dependency is down', async () => {
    prisma.$queryRaw.mockRejectedValue(new Error('connection refused'));
    redis.ping.mockResolvedValue('PONG');

    await expect(controller.check(res)).resolves.toEqual({
      status: 'error',
      db: 'down',
      valkey: 'up',
    });
    expect(status).toHaveBeenCalledWith(503);
  });
});
