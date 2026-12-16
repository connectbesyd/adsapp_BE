import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Module, type OnApplicationBootstrap } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Job, Queue } from 'bullmq';
import { NotifierModule } from '../../notifications/notifier.module';
import { AppointmentJobsService } from './appointment-jobs.service';

const EXPIRE = 'appointments.expire-pending';
const DAY_ALERT = 'appointments.day-alert';
const KEEP = { removeOnComplete: { count: 50 }, removeOnFail: { count: 200 } };

@Processor(QueueName.APPOINTMENTS)
export class AppointmentJobsProcessor extends WorkerHost {
  constructor(private readonly jobs: AppointmentJobsService) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    if (job.name === EXPIRE) return this.jobs.expirePending();
    if (job.name === DAY_ALERT) return this.jobs.dayAlerts();
    throw new Error(`Unknown job ${job.name} on queue ${QueueName.APPOINTMENTS}`);
  }
}

@Injectable()
export class AppointmentSchedules implements OnApplicationBootstrap {
  constructor(@InjectQueue(QueueName.APPOINTMENTS) private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'appointments-expire-pending',
      { every: 5 * 60_000 },
      { name: EXPIRE, opts: KEEP },
    );
    await this.queue.upsertJobScheduler(
      'appointments-day-alert',
      { pattern: '0 7 * * *', tz: 'Asia/Kolkata' },
      { name: DAY_ALERT, opts: KEEP },
    );
  }
}

/** Unanswered bookings and the 7 AM day alert; worker only. */
@Module({
  imports: [NotifierModule, BullModule.registerQueue({ name: QueueName.APPOINTMENTS })],
  providers: [AppointmentJobsService, AppointmentJobsProcessor, AppointmentSchedules],
})
export class AppointmentsWorkerModule {}
