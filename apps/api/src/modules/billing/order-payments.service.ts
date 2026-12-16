import { Injectable } from '@nestjs/common';
import { gstIncluded } from '@adsapp/shared';
import type { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { type InvoiceBuyer, InvoiceService } from './invoice.service';
import { paymentsUnavailable, RazorpayClient, type RazorpayPayment } from './razorpay.client';

type Tx = Prisma.TransactionClient;

/** What is bought with a one-time Razorpay order (rule 11). */
export type OrderPurpose = 'event' | 'whatsapp_recharge';

/** An unpaid order is reused for this long, so retrying Checkout doesn't pile up orders. */
const REUSE_ORDER_MS = 30 * 60_000;

/** Who pays and what is frozen on the payment at checkout. */
export interface OrderFields {
  shopId?: string;
  userId?: string;
  eventId?: string;
  whatsappPackId?: string;
  whatsappCredits?: number;
}

/** The ticket the browser opens Razorpay Checkout with. */
export interface OrderTicket {
  paymentId: string;
  razorpayOrderId: string;
  keyId: string;
  amount: number;
  currency: 'INR';
  description: string;
}

/** The payment row, locked, as `settle` hands it to the caller. */
export interface LockedPayment {
  id: string;
  amount: number;
  shopId: string | null;
  userId: string | null;
  eventId: string | null;
  whatsappCredits: number | null;
}

export interface CheckoutResult {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}

/**
 * The shared steps of every one-time Razorpay order (paid event posts U-31,
 * WhatsApp credit packs S-25; rule 11): the server sets the amount and
 * creates the order; Checkout's result is checked by signature and the
 * payment read back from Razorpay, never trusting the browser; the
 * `payment.captured` / `order.paid` webhook does the same if the browser never
 * returns. `settle` locks the payment row, so verify and the webhook settle it
 * once: paid, with the next GST invoice number and its frozen buyer, and in
 * the same transaction whatever was bought (the caller's `give`).
 */
@Injectable()
export class OrderPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly invoices: InvoiceService,
  ) {}

  /**
   * Reuses an unpaid order of the last 30 minutes with the same fields and
   * amount, or makes the payment row and then its Razorpay order.
   */
  async open(
    purpose: OrderPurpose,
    o: { amount: number; description: string; fields: OrderFields; notes: Record<string, string> },
    now = new Date(),
  ): Promise<OrderTicket> {
    const open = await this.prisma.payment.findFirst({
      where: {
        ...o.fields,
        purpose,
        status: 'created',
        amount: o.amount,
        razorpayOrderId: { not: null },
        createdAt: { gt: new Date(now.getTime() - REUSE_ORDER_MS) },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, razorpayOrderId: true },
    });
    if (open?.razorpayOrderId) return this.ticket(open.id, open.razorpayOrderId, o);

    const payment = await this.prisma.payment.create({
      data: {
        ...o.fields,
        purpose,
        amount: o.amount,
        gstAmount: gstIncluded(o.amount),
        status: 'created',
      },
      select: { id: true },
    });
    try {
      const order = await this.razorpay.createOrder({
        amount: o.amount,
        receipt: payment.id,
        notes: { kind: purpose, paymentId: payment.id, ...o.notes },
      });
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { razorpayOrderId: order.id },
      });
      return this.ticket(payment.id, order.id, o);
    } catch (error) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'failed', failureReason: 'The payment order could not be created.' },
      });
      throw error;
    }
  }

  /**
   * Checkout finished in the browser: checks the signature, finds our payment
   * (`owner` keeps it to the caller's own) and reads the payment back from
   * Razorpay. A captured payment is settled; an "authorized" one is captured
   * by Razorpay shortly and then settled by the webhook.
   */
  async verify(
    purpose: OrderPurpose,
    input: CheckoutResult,
    owner: OrderFields,
    settle: (paymentId: string, remote: RazorpayPayment) => Promise<void>,
    errors: { invalid: () => AppError; notFound: () => AppError },
  ): Promise<void> {
    if (!this.razorpay.enabled) throw paymentsUnavailable();
    if (
      !this.razorpay.verifyOrderCheckout(
        input.razorpayOrderId,
        input.razorpayPaymentId,
        input.razorpaySignature,
      )
    ) {
      throw errors.invalid();
    }
    const payment = await this.prisma.payment.findFirst({
      where: { ...owner, razorpayOrderId: input.razorpayOrderId, purpose },
      select: { id: true },
    });
    if (!payment) throw errors.notFound();
    const remote = await this.razorpay.fetchPayment(input.razorpayPaymentId);
    if (remote.order_id !== input.razorpayOrderId) throw errors.invalid();
    if (remote.status === 'captured') await settle(payment.id, remote);
  }

  /** Webhook payment.captured / order.paid. False when the order isn't of this purpose. */
  async onCaptured(
    purpose: OrderPurpose,
    remote: RazorpayPayment,
    settle: (paymentId: string, remote: RazorpayPayment) => Promise<void>,
  ): Promise<boolean> {
    const payment = await this.byOrder(purpose, remote.order_id);
    if (!payment) return false;
    if (remote.status === 'captured') await settle(payment.id, remote);
    return true;
  }

  /** Webhook payment.failed. False when the order isn't of this purpose. */
  async onFailed(purpose: OrderPurpose, remote: RazorpayPayment): Promise<boolean> {
    const payment = await this.byOrder(purpose, remote.order_id);
    if (!payment) return false;
    // Only a still-open payment: a retry on the same order may have succeeded already.
    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'created' },
      data: {
        status: 'failed',
        method: remote.method,
        failureReason: remote.error_description ?? 'Payment failed',
      },
    });
    return true;
  }

  /**
   * Marks the payment paid once, with its invoice, and runs `give` in the same
   * transaction. Null when it was settled already. Safe to call again.
   */
  async settle<T>(
    paymentId: string,
    remote: RazorpayPayment,
    give: (
      tx: Tx,
      row: LockedPayment,
    ) => Promise<{ buyer: Partial<InvoiceBuyer> & { buyerName: string }; result: T }>,
  ): Promise<T | null> {
    return this.prisma.$transaction(async (tx) => {
      // Row lock: a parallel verify/webhook waits here, then sees it paid.
      const [row] = await tx.$queryRaw<
        {
          status: string;
          amount: number;
          shop_id?: string | null;
          user_id?: string | null;
          event_id?: string | null;
          whatsapp_credits?: number | null;
        }[]
      >`SELECT status::text AS status, amount, shop_id, user_id, event_id, whatsapp_credits
        FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
      if (!row || (row.status !== 'created' && row.status !== 'failed')) return null;
      if (remote.amount !== row.amount) {
        throw new Error(`Payment ${paymentId}: paid ${remote.amount}, expected ${row.amount}`);
      }
      const { buyer, result } = await give(tx, {
        id: paymentId,
        amount: row.amount,
        shopId: row.shop_id ?? null,
        userId: row.user_id ?? null,
        eventId: row.event_id ?? null,
        whatsappCredits: row.whatsapp_credits ?? null,
      });
      const paidAt = new Date(remote.created_at * 1000);
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'paid',
          razorpayPaymentId: remote.id,
          method: remote.method,
          paidAt,
          failureReason: null,
          ...buyer,
          invoiceNumber: await this.invoices.nextNumber(tx, paidAt),
        },
      });
      return result;
    });
  }

  private byOrder(purpose: OrderPurpose, orderId: string | null | undefined) {
    if (!orderId) return Promise.resolve(null);
    return this.prisma.payment.findFirst({
      where: { razorpayOrderId: orderId, purpose },
      select: { id: true },
    });
  }

  private ticket(
    paymentId: string,
    orderId: string,
    o: { amount: number; description: string },
  ): OrderTicket {
    return {
      paymentId,
      razorpayOrderId: orderId,
      keyId: this.razorpay.keyId!,
      amount: o.amount,
      currency: 'INR',
      description: o.description,
    };
  }
}
