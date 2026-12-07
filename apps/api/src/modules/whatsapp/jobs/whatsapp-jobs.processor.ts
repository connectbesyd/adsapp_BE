import { Processor, WorkerHost } from '@nestjs/bullmq';
import { QueueName } from '@adsapp/shared';
import type { Job } from 'bullmq';
import { SEND_ATTEMPTS, WhatsappJob, type WhatsappSendJobData } from '../whatsapp-jobs';
import { WhatsappSendService } from './whatsapp-send.service';

/** Worker side of the `whatsapp` queue (S-25). */
@Processor(QueueName.WHATSAPP, { concurrency: 5 })
export class WhatsappJobsProcessor extends WorkerHost {
  constructor(private readonly sender: WhatsappSendService) {
    super();
  }

  async process(job: Job<WhatsappSendJobData>): Promise<unknown> {
    switch (job.name) {
      case WhatsappJob.SEND: {
        const attempts = job.opts.attempts ?? SEND_ATTEMPTS;
        return this.sender.run(job.data.messageId, job.attemptsMade + 1 >= attempts);
      }
      default:
        throw new Error(`Unknown job ${job.name} on queue ${QueueName.WHATSAPP}`);
    }
  }
}
