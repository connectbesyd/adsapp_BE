import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  type ShopWhatsapp,
  type VerifyWhatsappRechargeInput,
  type WhatsappCheckout,
  type WhatsappPack,
  withGst,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { InvoiceService } from '../billing/invoice.service';
import { OrderPaymentsService } from '../billing/order-payments.service';
import {
  paymentsUnavailable,
  RazorpayClient,
  type RazorpayPayment,
} from '../billing/razorpay.client';
import { NotifierService } from '../notifications/notifier.service';
import { addPaidCredits } from './whatsapp-credits';
import { WhatsappSettingsService } from './whatsapp-settings.service';

const invalid = () =>
  new AppError(
    ErrorCode.PAYMENT_INVALID,
    "We couldn't confirm this payment. If money was taken, the credits arrive within a few minutes.",
    HttpStatus.BAD_REQUEST,
  );
const notFound = () =>
  new AppError(ErrorCode.NOT_FOUND, 'Payment not found.', HttpStatus.NOT_FOUND);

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
 * Buying WhatsApp credits (S-25) through a one-time Razorpay order, like paid
 * event posts (`OrderPaymentsService`, rule 11): the amount is the pack's
 * price + GST read now, and the pack's credits are frozen on the payment at
 * checkout. Settling locks the payment row, so the credits are added exactly
 * once, with a GST invoice.
 */
@Injectable()
export class WhatsappRechargeService {
  private readonly logger = new Logger(WhatsappRechargeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
    private readonly orders: OrderPaymentsService,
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
    const pack = await this.prisma.whatsappPack.findUnique({ where: { code } });
    if (!pack || !pack.isActive || pack.price <= 0) {
      throw new AppError(
        ErrorCode.WHATSAPP_PACK_UNAVAILABLE,
        "This credit pack isn't on sale.",
        HttpStatus.CONFLICT,
      );
    }
    // After the pack check, so an unknown pack is 409, not 503 (TEST-14).
    if (!this.razorpay.enabled) {
      throw paymentsUnavailable("Online payment isn't available yet, so credits can't be bought.");
    }
    const ticket = await this.orders.open(
      'whatsapp_recharge',
      {
        amount: withGst(pack.price),
        description: `WhatsApp alerts: ${pack.credits} credits`,
        fields: { shopId, whatsappPackId: pack.id, whatsappCredits: pack.credits },
        notes: { shopId, pack: pack.code },
      },
      now,
    );
    return { ...ticket, credits: pack.credits };
  }

  /** Checkout finished in the browser. */
  async verify(shopId: string, input: VerifyWhatsappRechargeInput): Promise<ShopWhatsapp> {
    await this.orders.verify(
      'whatsapp_recharge',
      input,
      { shopId },
      (id, remote) => this.settle(id, remote),
      { invalid, notFound },
    );
    return this.settings.status(shopId);
  }

  /** Webhook payment.captured / order.paid. False when it isn't a recharge. */
  onCaptured(remote: RazorpayPayment): Promise<boolean> {
    return this.orders.onCaptured('whatsapp_recharge', remote, (id, r) => this.settle(id, r));
  }

  /** Webhook payment.failed. False when it isn't a recharge. */
  onFailed(remote: RazorpayPayment): Promise<boolean> {
    return this.orders.onFailed('whatsapp_recharge', remote);
  }

  /** Marks the payment paid and adds its credits, once. Safe to call again. */
  async settle(paymentId: string, remote: RazorpayPayment): Promise<void> {
    const outcome = await this.orders.settle(paymentId, remote, async (tx, row) => {
      if (!row.shopId || !row.whatsappCredits) {
        throw new Error(`WhatsApp recharge ${paymentId} has no shop or credits`);
      }
      const balance = await addPaidCredits(tx, row.shopId, row.whatsappCredits, {
        kind: 'recharge',
        paymentId,
      });
      const shop = await tx.shop.findUniqueOrThrow({
        where: { id: row.shopId },
        select: { ownerId: true },
      });
      return {
        buyer: await this.invoices.buyer(tx, row.shopId),
        result: {
          shopId: row.shopId,
          ownerId: shop.ownerId,
          credits: row.whatsappCredits,
          balance,
        },
      };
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
}
