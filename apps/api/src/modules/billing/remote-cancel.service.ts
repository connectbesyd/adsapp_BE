import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { QueueName } from '@adsapp/shared';
import type { Queue } from 'bullmq';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { AlertService } from '../../infra/alerts/alerts.module';
import { RazorpayClient } from './razorpay.client';

export const CANCEL_REMOTE_JOB = 'billing.cancel-remote';

export interface CancelRemoteJob {
  razorpaySubscriptionId: string;
  /** true: runs to the end of the paid month; false: ends now. */
  atCycleEnd: boolean;
}

/** About 2 hours in all: 1, 2, 4 … 64 minutes between tries. */
const ATTEMPTS = 8;
const FIRST_BACKOFF_MS = 60_000;

/** Razorpay statuses after which nothing can be charged any more. */
const ENDED = new Set(['cancelled', 'completed', 'expired']);

/**
 * Stopping a Razorpay subscription must not depend on Razorpay answering
 * the first time (audit B2): a cancel that is only logged leaves a shop
 * being charged every month for something it no longer has.
 *
 * `cancel` tries at once. If Razorpay fails, the row is marked
 * `remoteCancelPending` and a `billing.cancel-remote` job retries in the
 * worker; after the last try the team gets a Discord alert. The flag is
 * cleared when a try succeeds or Razorpay's subscription.cancelled webhook
 * arrives (SubscriptionEventsService.markCancelled).
 */
@Injectable()
export class RemoteCancelService {
  private readonly logger = new Logger(RemoteCancelService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly alerts: AlertService,
    @InjectQueue(QueueName.BILLING) private readonly queue: Queue,
  ) {}

  /** Never throws: on failure the cancel is queued. Returns true if Razorpay confirmed it now. */
  async cancel(razorpaySubscriptionId: string, atCycleEnd: boolean): Promise<boolean> {
    try {
      await this.razorpay.cancelSubscription(razorpaySubscriptionId, atCycleEnd);
      return true;
    } catch (error) {
      this.logger.warn(
        `Cancel of ${razorpaySubscriptionId} failed, retrying in the worker: ${String(error)}`,
      );
      await this.prisma.subscription.updateMany({
        where: { razorpaySubscriptionId },
        data: { remoteCancelPending: true },
      });
      const job: CancelRemoteJob = { razorpaySubscriptionId, atCycleEnd };
      await this.queue.add(CANCEL_REMOTE_JOB, job, {
        // One job per subscription: a repeat request joins the waiting one.
        jobId: `cancel-remote:${razorpaySubscriptionId}`,
        attempts: ATTEMPTS,
        backoff: { type: 'exponential', delay: FIRST_BACKOFF_MS },
        removeOnComplete: { count: 200 },
        removeOnFail: { count: 500 },
      });
      return false;
    }
  }

  /**
   * The worker's try. Already ended at Razorpay counts as done. Throws to
   * let BullMQ retry; on the last try alerts the team first.
   */
  async retry(job: CancelRemoteJob, lastAttempt: boolean): Promise<void> {
    const { razorpaySubscriptionId: id, atCycleEnd } = job;
    try {
      const remote = await this.razorpay.fetchSubscription(id);
      if (!ENDED.has(remote.status)) await this.razorpay.cancelSubscription(id, atCycleEnd);
      await this.prisma.subscription.updateMany({
        where: { razorpaySubscriptionId: id },
        data: { remoteCancelPending: false },
      });
      this.logger.log(`Cancel of ${id} confirmed by Razorpay`);
    } catch (error) {
      if (lastAttempt) {
        await this.alerts.send(
          `Razorpay subscription ${id} could not be cancelled after ${ATTEMPTS} tries (${String(error)}). ` +
            'Cancel it in the Razorpay dashboard, or the shop may be charged again.',
        );
      }
      throw error;
    }
  }
}
