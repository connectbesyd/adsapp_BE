import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  gstIncluded,
  type ShopWhatsapp,
  type VerifyWhatsappRechargeInput,
  type WhatsappCheckout,
  type WhatsappPack,
  withGst,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { InvoiceService } from '../billing/invoice.service';
import {
  paymentsUnavailable,
  RazorpayClient,
  type RazorpayPayment,
} from '../billing/razorpay.client';
import { NotifierService } from '../notifications/notifier.service';
import { addPaidCredits } from './whatsapp-credits';
import { WhatsappSettingsService } from './whatsapp-settings.service';

/** An unpaid order is reused for this long, so retrying Checkout doesn't pile up orders. */
const REUSE_ORDER_MS = 30 * 60_000;

const invalid = () =>
  new AppError(
    ErrorCode.PAYMENT_INVALID,
    "We couldn't confirm this payment. If money was taken, the credits arrive within a few minutes.",
    HttpStatus.BAD_REQUEST,
  );

interface PackRow {
  code: string;
  name: string;
  credits: number;
  price: number;
  isActive: boolean;
}

export function toPack(p: PackRow, paymentsOn: boolean): WhatsappPack {
  return {
    code: p.code,
    name: p.name,
    credits: p.credits,
    price: p.price,
    priceWithGst: withGst(p.price),
    buyable: paymentsOn && p.isActive && p.price > 0,
  };
}

/**
 * Buying WhatsApp credits (S-25), the same way as paid event posts (rule 11):
 * the server sets the amount (the pack's price + GST, read now) and creates a
 * Razorpay one-time order; the Checkout result is checked by signature and
 * read back from Razorpay; the `payment.captured` / `order.paid` webhook
 * finishes it if the browser never comes back. Settling locks the payment
 * row, so the credits are added exactly once, with a GST invoice. The pack's
 * credits are frozen on the payment at checkout.
 */
@Injectable()
export class WhatsappRechargeService {
  private readonly logger = new Logger(WhatsappRechargeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly invoices: InvoiceService,
    private readonly notifier: NotifierService,
    private readonly settings: WhatsappSettingsService,
  ) {}

  async packs(): Promise<WhatsappPack[]> {
    const rows = await this.prisma.whatsappPack.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { credits: 'asc' }],
    });
    return rows.map((p) => toPack(p, this.razorpay.enabled));
  }

  async checkout(shopId: string, code: string, now = new Date()): Promise<WhatsappCheckout> {
    if (!this.razorpay.enabled) {
      throw paymentsUnavailable("Online payment isn't available yet, so credits can't be bought.");
    }
    const pack = await this.prisma.whatsappPack.findUnique({ where: { code } });
    if (!pack || !pack.isActive || pack.price <= 0) {
      throw new AppError(
        ErrorCode.WHATSAPP_PACK_UNAVAILABLE,
        "This credit pack isn't on sale.",
        HttpStatus.CONFLICT,
      );
    }
    const amount = withGst(pack.price);
    const description = `WhatsApp alerts: ${pack.credits} credits`;

    const open = await this.prisma.payment.findFirst({
      where: {
        shopId,
        purpose: 'whatsapp_recharge',
        whatsappPackId: pack.id,
        whatsappCredits: pack.credits,
        status: 'created',
        amount,
        razorpayOrderId: { not: null },
        createdAt: { gt: new Date(now.getTime() - REUSE_ORDER_MS) },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, razorpayOrderId: true },
    });
    if (open?.razorpayOrderId) {
      return this.ticket(open.id, open.razorpayOrderId, amount, description, pack.credits);
    }

    const payment = await this.prisma.payment.create({
      data: {
        shopId,
        purpose: 'whatsapp_recharge',
        whatsappPackId: pack.id,
        whatsappCredits: pack.credits,
        amount,
        gstAmount: gstIncluded(amount),
        status: 'created',
      },
      select: { id: true },
    });
    try {
      const order = await this.razorpay.createOrder({
        amount,
        receipt: payment.id,
        notes: { kind: 'whatsapp_recharge', paymentId: payment.id, shopId, pack: pack.code },
      });
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { razorpayOrderId: order.id },
      });
      return this.ticket(payment.id, order.id, amount, description, pack.credits);
    } catch (error) {
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'failed', failureReason: 'The payment order could not be created.' },
      });
      throw error;
    }
  }

  /** Checkout finished in the browser. */
  async verify(shopId: string, input: VerifyWhatsappRechargeInput): Promise<ShopWhatsapp> {
    if (!this.razorpay.enabled) throw paymentsUnavailable();
    if (
      !this.razorpay.verifyOrderCheckout(
        input.razorpayOrderId,
        input.razorpayPaymentId,
        input.razorpaySignature,
      )
    ) {
      throw invalid();
    }
    const payment = await this.prisma.payment.findFirst({
      where: { razorpayOrderId: input.razorpayOrderId, shopId, purpose: 'whatsapp_recharge' },
      select: { id: true },
    });
    if (!payment)
      throw new AppError(ErrorCode.NOT_FOUND, 'Payment not found.', HttpStatus.NOT_FOUND);
    const remote = await this.razorpay.fetchPayment(input.razorpayPaymentId);
    if (remote.order_id !== input.razorpayOrderId) throw invalid();
    // "authorized" is captured by Razorpay shortly; the webhook then settles it.
    if (remote.status === 'captured') await this.settle(payment.id, remote);
    return this.settings.status(shopId);
  }

  /** Webhook payment.captured / order.paid. False when it isn't a recharge. */
  async onCaptured(remote: RazorpayPayment): Promise<boolean> {
    const payment = await this.byOrder(remote.order_id);
    if (!payment) return false;
    if (remote.status === 'captured') await this.settle(payment.id, remote);
    return true;
  }

  /** Webhook payment.failed. False when it isn't a recharge. */
  async onFailed(remote: RazorpayPayment): Promise<boolean> {
    const payment = await this.byOrder(remote.order_id);
    if (!payment) return false;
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

  /** Marks the payment paid and adds its credits, once. Safe to call again. */
  async settle(paymentId: string, remote: RazorpayPayment): Promise<void> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      // Row lock: a parallel verify/webhook waits here, then sees it paid.
      const [row] = await tx.$queryRaw<
        {
          status: string;
          amount: number;
          shop_id: string | null;
          whatsapp_credits: number | null;
        }[]
      >`SELECT status::text AS status, amount, shop_id, whatsapp_credits
        FROM payments WHERE id = ${paymentId}::uuid FOR UPDATE`;
      if (!row || (row.status !== 'created' && row.status !== 'failed')) return null;
      if (remote.amount !== row.amount || !row.shop_id || !row.whatsapp_credits) {
        throw new Error(
          `WhatsApp recharge ${paymentId}: paid ${remote.amount}, expected ${row.amount}`,
        );
      }
      const paidAt = new Date(remote.created_at * 1000);
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'paid',
          razorpayPaymentId: remote.id,
          method: remote.method,
          paidAt,
          failureReason: null,
          invoiceNumber: await this.invoices.nextNumber(tx, paidAt),
          ...(await this.invoices.buyer(tx, row.shop_id)),
        },
      });
      const balance = await addPaidCredits(tx, row.shop_id, row.whatsapp_credits, {
        kind: 'recharge',
        paymentId,
      });
      const shop = await tx.shop.findUniqueOrThrow({
        where: { id: row.shop_id },
        select: { ownerId: true },
      });
      return { shopId: row.shop_id, ownerId: shop.ownerId, credits: row.whatsapp_credits, balance };
    });
    if (!outcome) return;
    this.logger.log(`WhatsApp recharge ${paymentId}: +${outcome.credits} credits`);
    await this.invoices.email(paymentId);
    await this.notifier.notify([
      {
        userId: outcome.ownerId,
        type: 'system',
        shopId: outcome.shopId,
        title: 'WhatsApp credits added',
        body: `${outcome.credits} credits added. You now have ${outcome.balance} bought credits.`,
        link: '/shop/whatsapp',
      },
    ]);
  }

  private byOrder(orderId: string | null | undefined) {
    if (!orderId) return Promise.resolve(null);
    return this.prisma.payment.findFirst({
      where: { razorpayOrderId: orderId, purpose: 'whatsapp_recharge' },
      select: { id: true },
    });
  }

  private ticket(
    paymentId: string,
    orderId: string,
    amount: number,
    description: string,
    credits: number,
  ): WhatsappCheckout {
    return {
      paymentId,
      razorpayOrderId: orderId,
      keyId: this.razorpay.keyId!,
      amount,
      currency: 'INR',
      description,
      credits,
    };
  }
}
