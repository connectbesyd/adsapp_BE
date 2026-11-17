import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QueueName } from '@adsapp/shared';
import { type Env } from '../../config/env.schema';
import { createRedisClient } from '../redis/redis.factory';

/**
 * BullMQ root config on Valkey. The API enqueues jobs; processors are
 * registered only in WorkerModule. Register a queue per domain with
 * `BullModule.registerQueue({ name: QueueName.X })` in the domain module.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        // BullMQ requires maxRetriesPerRequest: null for blocking worker connections.
        connection: createRedisClient(config.get('REDIS_URL', { infer: true }), {
          maxRetriesPerRequest: null,
        }),
        prefix: 'adsapp:bull',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { age: 24 * 3600, count: 1000 },
          removeOnFail: { age: 7 * 24 * 3600 },
        },
      }),
    }),
    BullModule.registerQueue({ name: QueueName.DEFAULT }),
  ],
  exports: [BullModule],
})
export class QueueModule {}
