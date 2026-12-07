import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ErrorCode, formatRupees, GST_PERCENT, type PlaceRef } from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import { type Env } from '../../config/env.schema';
import type { Prisma } from '../../generated/prisma/client';
import { MailService } from '../../infra/mail/mail.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { placeRefs } from '../places/places.service';
import { financialYear, invoiceNumber } from './billing-rules';

type Tx = Prisma.TransactionClient;

const invoiceInclude = {
  subscription: {
    select: { kind: true, plan: { select: { name: true } }, package: { select: { name: true } } },
  },
  shop: {
    select: {
      name: true,
      addressLine: true,
      pincode: true,
      owner: { select: { name: true, email: true, phone: true } },
    },
  },
  user: { select: { name: true, email: true } },
  event: { select: { title: true } },
} satisfies Prisma.PaymentInclude;

type InvoiceRow = Prisma.PaymentGetPayload<{ include: typeof invoiceInclude }>;

/** The buyer fields frozen on a payment when it is paid. */
export interface InvoiceBuyer {
  buyerName: string;
  buyerContact: string | null;
  buyerAddress: string | null;
  placeOfSupply: string | null;
}

/**
 * GST invoices for paid payments (S-04, U-31): consecutive numbers per
 * financial year ("ADS/26-27/000123", gap-free: assigned in the payment's
 * transaction), an HTML invoice that can be opened or printed, and an email
 * copy when the payment is made. Shop payments are billed to the shop and
 * emailed to the owner; event payments are billed to the poster and emailed to
 * them. Who it is billed to (name, contact, address, place of supply) is
 * stored on the payment when it is paid (`buyer`), so an invoice never changes
 * after it is issued.
 * Amounts include 18% GST: CGST 9% + SGST 9% when the place of supply is the
 * seller's state, else IGST 18%.
 */
@Injectable()
export class InvoiceService {
  private readonly logger = new Logger(InvoiceService.name);
  private readonly seller: { name: string; gstin?: string; address?: string; state: string };

  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly mail: MailService,
    config: ConfigService<Env, true>,
  ) {
    this.seller = {
      name: config.get('INVOICE_SELLER_NAME', { infer: true }),
      gstin: config.get('INVOICE_SELLER_GSTIN', { infer: true }),
      address: config.get('INVOICE_SELLER_ADDRESS', { infer: true }),
      state: config.get('INVOICE_SELLER_STATE', { infer: true }),
    };
  }

  /** The next invoice number; call inside the transaction that marks the payment paid. */
  async nextNumber(tx: Tx, paidAt: Date): Promise<string> {
    const fy = financialYear(paidAt);
    return invoiceNumber(fy, await this.settings.nextInSequence(tx, `invoice_seq:${fy}`));
  }

  /**
   * Who a shop payment is billed to, as of now: the shop's name, its owner's
   * name, its address and the state of its pincode. Store it on the payment in
   * the transaction that marks it paid.
   */
  async buyer(tx: Tx, shopId: string): Promise<InvoiceBuyer> {
    const shop = await tx.shop.findUniqueOrThrow({
      where: { id: shopId },
      select: { name: true, addressLine: true, pincode: true, owner: { select: { name: true } } },
    });
    const place = shop.pincode ? (await placeRefs(tx, [shop.pincode])).get(shop.pincode) : undefined;
    const address = [shop.addressLine, place?.name, place?.district, shop.pincode]
      .filter(Boolean)
      .join(', ');
    return {
      buyerName: shop.name,
      buyerContact: shop.owner.name || null,
      buyerAddress: address || null,
      placeOfSupply: place?.state ?? null,
    };
  }

  /** The invoice page (HTML) of a paid payment of this shop. */
  async html(shopId: string, paymentId: string): Promise<string> {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, shopId },
      include: invoiceInclude,
    });
    if (!payment?.invoiceNumber) {
      throw new AppError(ErrorCode.NOT_FOUND, 'No invoice for this payment.', HttpStatus.NOT_FOUND);
    }
    return await this.render(payment);
  }

  /** The invoice page of a paid event payment of this poster (U-32). */
  async htmlForPoster(userId: string, paymentId: string): Promise<string> {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, userId, purpose: 'event' },
      include: invoiceInclude,
    });
    if (!payment?.invoiceNumber) {
      throw new AppError(ErrorCode.NOT_FOUND, 'No invoice for this payment.', HttpStatus.NOT_FOUND);
    }
    return await this.render(payment);
  }

  /** Emails the invoice to the owner (or the poster). Never throws (the payment is already recorded). */
  async email(paymentId: string): Promise<void> {
    try {
      const payment = await this.prisma.payment.findUnique({
        where: { id: paymentId },
        include: invoiceInclude,
      });
      const to = payment?.purpose === 'event' ? payment.user?.email : payment?.shop?.owner.email;
      if (!payment?.invoiceNumber || !to) return;
      await this.mail.send({
        to,
        subject: `Adsapp invoice ${payment.invoiceNumber}: ₹${formatRupees(payment.amount)} paid`,
        text: `Thank you. We received ₹${formatRupees(payment.amount)} (incl. GST) for ${describe(payment)}. Invoice ${payment.invoiceNumber} is attached below and in Plan & billing.`,
        html: await this.render(payment),
      });
    } catch (error) {
      this.logger.warn(`Invoice email for payment ${paymentId} failed: ${String(error)}`);
    }
  }

  /**
   * The invoice HTML. Shop payments paid before the buyer was stored (none
   * after the backfill migration) fall back to the shop's current details.
   */
  private async render(p: InvoiceRow): Promise<string> {
    const live =
      p.buyerName === null && p.purpose !== 'event' && p.shop?.pincode
        ? (await placeRefs(this.prisma, [p.shop.pincode])).get(p.shop.pincode)
        : undefined;
    return this.page(p, billedTo(p, live ?? null));
  }

  private page(p: InvoiceRow, buyer: ReturnType<typeof billedTo>): string {
    const taxable = p.amount - p.gstAmount;
    const shopState = buyer.state;
    const intraState = !!shopState && shopState.toLowerCase() === this.seller.state.toLowerCase();
    const half = Math.floor(p.gstAmount / 2);
    const taxRows = intraState
      ? [
          [`CGST @ ${GST_PERCENT / 2}%`, half],
          [`SGST @ ${GST_PERCENT / 2}%`, p.gstAmount - half],
        ]
      : [[`IGST @ ${GST_PERCENT}%`, p.gstAmount]];
    const rupees = (paise: number) => `₹${formatRupees(paise)}`;
    const date = (d: Date | null) =>
      d ? d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' }) : '';
    const shopAddress = buyer.address;
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Invoice ${esc(p.invoiceNumber)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:720px;margin:24px auto;color:#111;padding:0 16px}
table{width:100%;border-collapse:collapse;margin:16px 0}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:left}
td.n,th.n{text-align:right}h1{font-size:20px}small{color:#555}</style></head><body>
<h1>Tax invoice</h1>
<p><strong>${esc(this.seller.name)}</strong><br>${esc(this.seller.address ?? '')}${
      this.seller.gstin ? `<br>GSTIN ${esc(this.seller.gstin)}` : ''
    }<br>State: ${esc(this.seller.state)}</p>
<p>Invoice no. <strong>${esc(p.invoiceNumber)}</strong><br>Date: ${date(p.paidAt)}<br>
Payment: ${esc(p.method ?? 'online')}${p.razorpayPaymentId ? ` · ${esc(p.razorpayPaymentId)}` : ''}</p>
<p>Billed to: <strong>${esc(buyer.name)}</strong><br>${esc(buyer.contact)}<br>${esc(
      shopAddress,
    )}${shopState ? `<br>Place of supply: ${esc(shopState)}` : ''}</p>
<table><tr><th>Description</th><th>SAC</th><th class="n">Amount</th></tr>
<tr><td>${esc(describe(p))}${
      p.periodStart && p.periodEnd
        ? `<br><small>${date(p.periodStart)} – ${date(p.periodEnd)}</small>`
        : ''
    }</td><td>998365</td><td class="n">${rupees(taxable)}</td></tr>
${taxRows.map(([label, value]) => `<tr><td>${label}</td><td></td><td class="n">${rupees(value as number)}</td></tr>`).join('')}
<tr><th>Total</th><th></th><th class="n">${rupees(p.amount)}</th></tr></table>
${p.refundedAmount > 0 ? `<p>Refunded: ${rupees(p.refundedAmount)}</p>` : ''}
<p><small>Computer-generated invoice; no signature needed.</small></p></body></html>`;
  }
}

/** Who the invoice is billed to: the shop, or the person who paid for an event post. */
function billedTo(
  p: InvoiceRow,
  place: PlaceRef | null,
): {
  name: string;
  contact: string;
  address: string;
  state: string | null;
} {
  if (p.buyerName !== null) {
    return {
      name: p.buyerName,
      contact: p.buyerContact ?? '',
      address: p.buyerAddress ?? '',
      state: p.placeOfSupply,
    };
  }
  if (p.purpose === 'event' || !p.shop) {
    return {
      name: p.user?.name ?? 'Adsapp customer',
      contact: '',
      address: '',
      state: p.placeOfSupply,
    };
  }
  return {
    name: p.shop.name,
    contact: p.shop.owner.name ?? '',
    address: [p.shop.addressLine, place?.name, place?.district, p.shop.pincode]
      .filter(Boolean)
      .join(', '),
    state: place?.state ?? null,
  };
}

function describe(p: {
  purpose: string;
  whatsappCredits?: number | null;
  subscription: InvoiceRow['subscription'];
  event: InvoiceRow['event'];
}): string {
  if (p.purpose === 'event') {
    return p.event ? `Adsapp event post: ${p.event.title}` : 'Adsapp event post';
  }
  if (p.purpose === 'delivery_addon') return 'Adsapp Delivery add-on (1 month)';
  if (p.purpose === 'banner') return 'Adsapp banner slot';
  if (p.purpose === 'whatsapp_recharge') {
    return `Adsapp WhatsApp order alerts: ${p.whatsappCredits ?? ''} credits`.replace(':  ', ': ');
  }
  if (p.subscription?.package) return `Adsapp ${p.subscription.package.name} (1 month)`;
  return `Adsapp ${p.subscription?.plan?.name ?? ''} plan (1 month)`.replace('  ', ' ');
}

function esc(value: string | null): string {
  return (value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
