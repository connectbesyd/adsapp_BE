import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AdminShopWhatsapp,
  type AdminWhatsappPack,
  type AdjustWhatsappCreditsInput,
  type CreateWhatsappPackInput,
  ErrorCode,
  maskPhone,
  type UpdateWhatsappPackInput,
  type UserRole,
} from '@adsapp/shared';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { RazorpayClient } from '../billing/razorpay.client';
import { addPaidCredits, creditsView, planAllowance } from './whatsapp-credits';
import { toPack } from './whatsapp-recharge.service';
import { toEntries } from './whatsapp-settings.service';

type PackRow = Prisma.WhatsappPackGetPayload<object>;

const notFound = (what: string) =>
  new AppError(ErrorCode.NOT_FOUND, `${what} not found.`, HttpStatus.NOT_FOUND);

/**
 * WhatsApp credits in the admin panel (S-25, A-09): credit packs and their
 * prices (super admin), each shop's balance and history, and manual
 * adjustments (super admin, with a reason). Every change is in the activity log.
 */
@Injectable()
export class WhatsappAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly razorpay: RazorpayClient,
  ) {}

  async packs(): Promise<AdminWhatsappPack[]> {
    const rows = await this.prisma.whatsappPack.findMany({
      orderBy: [{ sortOrder: 'asc' }, { credits: 'asc' }],
    });
    return rows.map((p) => this.toAdminPack(p));
  }

  async createPack(
    actorId: string,
    input: CreateWhatsappPackInput,
    ip: string | null,
  ): Promise<AdminWhatsappPack> {
    const pack = await this.prisma.$transaction(async (tx) => {
      const exists = await tx.whatsappPack.findUnique({ where: { code: input.code } });
      if (exists) {
        throw new AppError(
          ErrorCode.WHATSAPP_PACK_EXISTS,
          'A pack with this code already exists.',
          HttpStatus.CONFLICT,
        );
      }
      const created = await tx.whatsappPack.create({
        data: {
          code: input.code,
          name: input.name,
          credits: input.credits,
          price: input.price,
          isActive: input.isActive ?? true,
          sortOrder: input.sortOrder ?? 0,
        },
      });
      await logActivity(tx, {
        actorId,
        action: 'whatsapp_pack.create',
        targetType: 'whatsapp_pack',
        targetId: created.code,
        after: packLog(created),
        ip,
      });
      return created;
    });
    return this.toAdminPack(pack);
  }

  /** New prices and sizes apply to new checkouts; credits bought earlier never change. */
  async updatePack(
    actorId: string,
    code: string,
    input: UpdateWhatsappPackInput,
    ip: string | null,
  ): Promise<AdminWhatsappPack> {
    const pack = await this.prisma.$transaction(async (tx) => {
      const before = await tx.whatsappPack.findUnique({ where: { code } });
      if (!before) throw notFound('Pack');
      const after = await tx.whatsappPack.update({ where: { code }, data: input });
      await logActivity(tx, {
        actorId,
        action: 'whatsapp_pack.update',
        targetType: 'whatsapp_pack',
        targetId: code,
        before: packLog(before),
        after: packLog(after),
        ip,
      });
      return after;
    });
    return this.toAdminPack(pack);
  }

  /** Balance and the last 50 changes. Support sees the alert number masked. */
  async shop(shopId: string, role: UserRole, now = new Date()): Promise<AdminShopWhatsapp> {
    const exists = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { id: true },
    });
    if (!exists) throw notFound('Shop');
    const [row, allowance, entries] = await Promise.all([
      this.prisma.shopWhatsapp.findUnique({ where: { shopId } }),
      planAllowance(this.prisma, shopId, now),
      this.prisma.whatsappCreditEntry.findMany({
        where: { shopId },
        orderBy: { id: 'desc' },
        take: 50,
      }),
    ]);
    const number = row?.verifiedAt ? row.alertNumber : null;
    return {
      enabled: row?.enabled ?? false,
      alertNumber: role === 'support' ? maskPhone(number) : number,
      verifiedAt: row?.verifiedAt?.toISOString() ?? null,
      credits: creditsView(allowance, row ?? { paidCredits: 0, planMonth: null, planUsed: 0 }, now),
      history: await toEntries(this.prisma, entries),
    };
  }

  /** Super admin only: adds (+) or takes (−) bought credits, with a reason. */
  async adjust(
    actorId: string,
    shopId: string,
    input: AdjustWhatsappCreditsInput,
    ip: string | null,
  ): Promise<AdminShopWhatsapp> {
    await this.prisma.$transaction(async (tx) => {
      const shop = await tx.shop.findUnique({ where: { id: shopId }, select: { id: true } });
      if (!shop) throw notFound('Shop');
      const before = await tx.shopWhatsapp.findUnique({
        where: { shopId },
        select: { paidCredits: true },
      });
      const after = await addPaidCredits(tx, shopId, input.credits, {
        kind: 'adjustment',
        actorId,
        note: input.reason,
      });
      await logActivity(tx, {
        actorId,
        action: 'whatsapp_credits.adjust',
        targetType: 'shop',
        targetId: shopId,
        before: { paidCredits: before?.paidCredits ?? 0 },
        after: { paidCredits: after, credits: input.credits, reason: input.reason },
        ip,
      });
    });
    return this.shop(shopId, 'super_admin');
  }

  private toAdminPack(p: PackRow): AdminWhatsappPack {
    return {
      ...toPack(p, this.razorpay.enabled),
      id: p.id,
      isActive: p.isActive,
      sortOrder: p.sortOrder,
      updatedAt: p.updatedAt.toISOString(),
    };
  }
}

function packLog(p: PackRow) {
  return {
    name: p.name,
    credits: p.credits,
    price: p.price,
    isActive: p.isActive,
    sortOrder: p.sortOrder,
  };
}
