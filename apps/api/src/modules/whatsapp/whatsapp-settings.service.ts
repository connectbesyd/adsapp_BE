import { HttpStatus, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type OtpSent,
  type ShopWhatsapp,
  WHATSAPP,
  type WhatsappCreditEntry,
  type WhatsappHistory,
} from '@adsapp/shared';
import { AppError } from '../../common/errors/app-error';
import { RateLimitService } from '../../common/rate-limit/rate-limit.service';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { WhatsappClient } from '../../infra/whatsapp/whatsapp.client';
import { OtpService, type OtpTarget } from '../auth/otp/otp.service';
import { creditsView, planAllowance } from './whatsapp-credits';

/** Number codes a shop may ask for per day, whatever the number (each costs a message). */
const CODES_PER_SHOP_PER_DAY = 5;

const EMPTY = { paidCredits: 0, planMonth: null, planUsed: 0 };

const target = (phone: string): OtpTarget => ({
  purpose: 'whatsapp_number',
  channel: 'whatsapp',
  to: phone,
});

/**
 * The owner's WhatsApp alerts card (S-25): the alert number (checked with a
 * code sent to it on WhatsApp, so alerts never go to a stranger), the switch,
 * the credits and their history.
 */
@Injectable()
export class WhatsappSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: WhatsappClient,
    private readonly otp: OtpService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async status(shopId: string, now = new Date()): Promise<ShopWhatsapp> {
    const [shop, row, allowance] = await Promise.all([
      this.prisma.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { whatsapp: true, deliveryAddonUntil: true },
      }),
      this.prisma.shopWhatsapp.findUnique({ where: { shopId } }),
      planAllowance(this.prisma, shopId, now),
    ]);
    const credits = creditsView(allowance, row ?? EMPTY, now);
    const verified = Boolean(row?.alertNumber && row.verifiedAt);
    return {
      available: this.client.available,
      enabled: row?.enabled ?? false,
      alertNumber: verified ? row!.alertNumber : null,
      verifiedAt: verified ? row!.verifiedAt!.toISOString() : null,
      suggestedNumber: shop.whatsapp,
      deliveryActive: Boolean(shop.deliveryAddonUntil && shop.deliveryAddonUntil > now),
      credits,
      pausedReason: !this.client.available
        ? 'unavailable'
        : !row?.enabled
          ? 'off'
          : !verified
            ? 'no_number'
            : credits.total === 0
              ? 'no_credits'
              : null,
    };
  }

  /** Switching on needs a verified number; switching off always works. */
  async update(shopId: string, enabled: boolean): Promise<ShopWhatsapp> {
    if (enabled) {
      this.assertAvailable();
      const row = await this.prisma.shopWhatsapp.findUnique({
        where: { shopId },
        select: { alertNumber: true, verifiedAt: true },
      });
      if (!row?.alertNumber || !row.verifiedAt) {
        throw new AppError(
          ErrorCode.WHATSAPP_NUMBER_NOT_VERIFIED,
          'Add and verify the WhatsApp number that should get order alerts first.',
          HttpStatus.CONFLICT,
        );
      }
    }
    await this.prisma.shopWhatsapp.upsert({
      where: { shopId },
      create: { shopId, enabled },
      update: { enabled },
    });
    return this.status(shopId);
  }

  /** Sends a 6-digit code to the number on WhatsApp (OTP limits apply). */
  async sendCode(shopId: string, phone: string): Promise<OtpSent> {
    this.assertAvailable();
    await this.rateLimit.consume(
      `whatsapp:code:${shopId}`,
      CODES_PER_SHOP_PER_DAY,
      86_400,
      'Too many WhatsApp codes today. Try again tomorrow.',
    );
    return this.otp.send(target(phone));
  }

  /** The right code makes the number the alert number and switches alerts on. */
  async verifyNumber(shopId: string, phone: string, code: string): Promise<ShopWhatsapp> {
    await this.otp.verify(target(phone), code);
    const now = new Date();
    await this.prisma.shopWhatsapp.upsert({
      where: { shopId },
      create: { shopId, alertNumber: phone, verifiedAt: now, enabled: true },
      update: { alertNumber: phone, verifiedAt: now, enabled: true },
    });
    return this.status(shopId, now);
  }

  async history(shopId: string, cursor?: string): Promise<WhatsappHistory> {
    const rows = await this.prisma.whatsappCreditEntry.findMany({
      where: { shopId, ...(cursor && { id: { lt: cursor } }) },
      orderBy: { id: 'desc' },
      take: WHATSAPP.HISTORY_PAGE + 1,
    });
    const page = rows.slice(0, WHATSAPP.HISTORY_PAGE);
    return {
      items: await toEntries(this.prisma, page),
      nextCursor: rows.length > WHATSAPP.HISTORY_PAGE ? page[page.length - 1]!.id : null,
    };
  }

  private assertAvailable(): void {
    if (!this.client.available) {
      throw new AppError(
        ErrorCode.WHATSAPP_UNAVAILABLE,
        "WhatsApp alerts aren't available yet.",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }
}

type EntryRow = Prisma.WhatsappCreditEntryGetPayload<object>;

/** Ledger rows with their order numbers (one query for the page). */
export async function toEntries(
  db: Pick<PrismaService, 'order'>,
  rows: EntryRow[],
): Promise<WhatsappCreditEntry[]> {
  const orderIds = [...new Set(rows.map((r) => r.orderId).filter((id): id is string => !!id))];
  const orders = orderIds.length
    ? await db.order.findMany({
        where: { id: { in: orderIds } },
        select: { id: true, number: true },
      })
    : [];
  const numbers = new Map(orders.map((o) => [o.id, String(o.number)]));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    source: r.source,
    credits: r.credits,
    paidBalanceAfter: r.paidBalanceAfter,
    orderId: r.orderId,
    orderNumber: r.orderId ? (numbers.get(r.orderId) ?? null) : null,
    paymentId: r.paymentId,
    note: r.note,
    createdAt: r.createdAt.toISOString(),
  }));
}
