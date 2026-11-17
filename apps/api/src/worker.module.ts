import { Module } from '@nestjs/common';
import { AppConfigModule } from './config/config.module';
import { PrismaModule } from './infra/prisma/prisma.module';
import { QueueModule } from './infra/queue/queue.module';
import { RedisModule } from './infra/redis/redis.module';

/**
 * Background worker (no HTTP). Job processors (`@Processor(QueueName.X)`)
 * are registered here as they are built.
 */
@Module({
  imports: [AppConfigModule, PrismaModule, RedisModule, QueueModule],
})
export class WorkerModule {}
