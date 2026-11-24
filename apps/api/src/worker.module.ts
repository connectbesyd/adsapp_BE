import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { AppConfigModule } from './config/config.module';
import { MailModule } from './infra/mail/mail.module';
import { PrismaModule } from './infra/prisma/prisma.module';
import { QueueModule } from './infra/queue/queue.module';
import { RedisModule } from './infra/redis/redis.module';
import { AnalyticsWorkerModule } from './modules/analytics/jobs/analytics-worker.module';
import { BillingWorkerModule } from './modules/billing/jobs/billing-worker.module';
import { MaintenanceWorkerModule } from './modules/maintenance/maintenance-worker.module';
import { NotificationsWorkerModule } from './modules/notifications/jobs/notifications-worker.module';
import { ShopsWorkerModule } from './modules/shops/jobs/shops-worker.module';

/**
 * Background worker (no HTTP). Job processors (`@Processor(QueueName.X)`)
 * are registered here as they are built; repeating jobs are scheduled by
 * each worker module when it starts.
 */
@Module({
  imports: [
    AppConfigModule,
    PrismaModule,
    RedisModule,
    QueueModule,
    MailModule,
    CommonModule,
    ShopsWorkerModule,
    NotificationsWorkerModule,
    AnalyticsWorkerModule,
    BillingWorkerModule,
    MaintenanceWorkerModule,
  ],
})
export class WorkerModule {}
