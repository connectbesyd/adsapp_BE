import { type DynamicModule, Module, type Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { CommonModule } from './common/common.module';
import { AppConfigModule } from './config/config.module';
import { AlertsModule } from './infra/alerts/alerts.module';
import { MailModule } from './infra/mail/mail.module';
import { PrismaModule } from './infra/prisma/prisma.module';
import { JobFailureAlerts } from './infra/queue/job-failure-alerts';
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
import { WORKER_GROUPS, type WorkerGroup } from './worker-queues';

/** The worker module of each queue group (`WORKER_QUEUES`). */
const GROUP_MODULES: Record<WorkerGroup, Type> = {
  shops: ShopsWorkerModule,
  notifications: NotificationsWorkerModule,
  analytics: AnalyticsWorkerModule,
  billing: BillingWorkerModule,
  maintenance: MaintenanceWorkerModule,
  appointments: AppointmentsWorkerModule,
  creators: CreatorsWorkerModule,
  whatsapp: WhatsappWorkerModule,
  media: MediaWorkerModule,
};

/**
 * Background worker (no HTTP). Job processors (`@Processor(QueueName.X)`)
 * are registered here as they are built; repeating jobs are scheduled by
 * each worker module when it starts. `forQueues` runs only some queue groups,
 * so photo processing or push can run in containers of their own and scale
 * apart (audit LIM-8, LIM-17); several copies of a group are safe (BullMQ
 * hands each job to one worker, and schedules are upserted by id).
 */
@Module({})
export class WorkerModule {
  static forQueues(groups: readonly WorkerGroup[] = WORKER_GROUPS): DynamicModule {
    return {
      module: WorkerModule,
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
        DiscoveryModule,
        ...groups.map((g) => GROUP_MODULES[g]),
      ],
      providers: [JobFailureAlerts],
    };
  }
}
