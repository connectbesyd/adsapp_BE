import { Module } from '@nestjs/common';
import { CommonModule } from './common/common.module';
import { AppConfigModule } from './config/config.module';
import { AlertsModule } from './infra/alerts/alerts.module';
import { MailModule } from './infra/mail/mail.module';
import { PrismaModule } from './infra/prisma/prisma.module';
import { QueueModule } from './infra/queue/queue.module';
import { RedisModule } from './infra/redis/redis.module';
import { StorageModule } from './infra/storage/storage.module';
import { WhatsappClientModule } from './infra/whatsapp/whatsapp.module';
import { AnalyticsWorkerModule } from './modules/analytics/jobs/analytics-worker.module';
import { AppointmentsWorkerModule } from './modules/appointments/jobs/appointments-worker.module';
import { CreatorsWorkerModule } from './modules/creators/jobs/creators-worker.module';
import { BillingWorkerModule } from './modules/billing/jobs/billing-worker.module';
import { MaintenanceWorkerModule } from './modules/maintenance/maintenance-worker.module';
import { NotificationsWorkerModule } from './modules/notifications/jobs/notifications-worker.module';
import { ShopsWorkerModule } from './modules/shops/jobs/shops-worker.module';
import { WhatsappWorkerModule } from './modules/whatsapp/jobs/whatsapp-worker.module';
import { MediaWorkerModule } from './modules/media/jobs/media-worker.module';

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
    AlertsModule,
    StorageModule,
    WhatsappClientModule,
    CommonModule,
    ShopsWorkerModule,
    NotificationsWorkerModule,
    AnalyticsWorkerModule,
    BillingWorkerModule,
    MaintenanceWorkerModule,
    AppointmentsWorkerModule,
    CreatorsWorkerModule,
    WhatsappWorkerModule,
    MediaWorkerModule,
  ],
})
export class WorkerModule {}
