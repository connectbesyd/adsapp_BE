import { Injectable, Logger } from '@nestjs/common';
import { formatRupees } from '@adsapp/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { AlertService } from '../../infra/alerts/alerts.module';
import { RazorpayClient, RazorpayError } from './razorpay.client';
import { RemoteCancelService } from './remote-cancel.service';

export interface LateCharge {
  razorpayPaymentId: string;
  amount: number;
}

/**
 * Razorpay charged, or switched on, a subscription that already ended here
 * (audit B1): a checkout dropped as unfinished and paid later through its
 * link, or a plan the shop switched away from whose cancel hadn't reached
 * Razorpay. It is never switched back on. Instead:
 *  - the Razorpay subscription is cancelled, so it can't charge again;
 *  - the payment (already recorded, without an invoice) is refunded in full;
 *  - the team gets a Discord alert.
 * Safe to repeat (webhooks are retried): a refund Razorpay refuses because it
 * was already made counts as done.
 */
@Injectable()
export class LatePaymentService {
  private readonly logger = new Logger(LatePaymentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly remoteCancel: RemoteCancelService,
    private readonly alerts: AlertService,
  ) {}

  async reject(
    sub: { id: string; shopId: string; status: string; razorpaySubscriptionId: string | null },
    charge: LateCharge | null,
    firstTime: boolean,
  ): Promise<void> {
    if (sub.razorpaySubscriptionId)
      await this.remoteCancel.cancel(sub.razorpaySubscriptionId, false);
    const alert = (money: string) =>
      firstTime
        ? this.alerts.send(
            `Razorpay activated subscription ${sub.razorpaySubscriptionId ?? sub.id} of shop ${sub.shopId}, ` +
              `which had already ${sub.status === 'expired' ? 'expired' : 'been cancelled'} here. ` +
              `It was not switched back on and was cancelled at Razorpay; ${money}.`,
          )
        : Promise.resolve();
    if (!charge) return alert('no payment came with it');

    const paid = `the payment of ₹${formatRupees(charge.amount)} (${charge.razorpayPaymentId})`;
    let refunded: boolean;
    try {
      refunded = await this.refund(sub.id, charge);
    } catch (error) {
      await alert(`${paid} is not refunded yet: Razorpay is not answering, the refund is retried`);
      throw error;
    }
    await alert(
      refunded
        ? `${paid} was refunded automatically`
        : `${paid} could NOT be refunded: refund it in the Razorpay dashboard`,
    );
  }

  /** Full refund unless already refunded. Returns false if Razorpay refused for another reason. */
  private async refund(subscriptionId: string, charge: LateCharge): Promise<boolean> {
    const payment = await this.prisma.payment.findUnique({
      where: { razorpayPaymentId: charge.razorpayPaymentId },
      select: { amount: true, refundedAmount: true },
    });
    const left = (payment?.amount ?? charge.amount) - (payment?.refundedAmount ?? 0);
    if (left <= 0) return true;
    try {
      await this.razorpay.refund(charge.razorpayPaymentId, left, {
        reason: 'Payment for a subscription that had already ended',
        subscriptionId,
      });
      this.logger.warn(
        `Refunded ₹${formatRupees(left)} of ${charge.razorpayPaymentId} (late payment)`,
      );
      return true;
    } catch (error) {
      // 4xx: Razorpay refuses, e.g. it was already refunded by an earlier try.
      if (error instanceof RazorpayError && error.razorpayStatus < 500) {
        this.logger.warn(`Refund of ${charge.razorpayPaymentId} refused: ${error.message}`);
        return false;
      }
      throw error; // Razorpay down: the webhook is retried, and so is the refund.
    }
  }
}
