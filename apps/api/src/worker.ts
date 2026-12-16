import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';
import { parseWorkerQueues } from './worker-queues';

async function bootstrap(): Promise<void> {
  // Read before the app exists: it decides which modules the app has. The
  // value is also declared (and documented) in env.schema.ts.
  const groups = parseWorkerQueues(process.env.WORKER_QUEUES ?? 'all');
  const app = await NestFactory.createApplicationContext(WorkerModule.forQueues(groups), {
    bufferLogs: true,
  });
  app.useLogger(new Logger());
  // SIGTERM/SIGINT close queues, Valkey and Prisma cleanly.
  app.enableShutdownHooks();
  Logger.log(`Worker started: ${groups.join(', ')}`, 'Bootstrap');
}

void bootstrap();
