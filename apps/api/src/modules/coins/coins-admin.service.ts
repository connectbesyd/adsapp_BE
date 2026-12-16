import { HttpStatus, Injectable } from '@nestjs/common';
import {
  type AdminSignupPage,
  type adminSignupQuerySchema,
  type CoinsHeld,
  ErrorCode,
  type VoidSignupsResult,
  type voidSignupsSchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { SettingsService } from '../../common/settings/settings.service';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { NotifierService } from '../notifications/notifier.service';
import { takeBackCoins } from './coin-ledger';

type Query = z.output<typeof adminSignupQuerySchema>;
type Void = z.output<typeof voidSignupsSchema>;

/**
 * Code abuse controls (CR-17), managers and above: the sign-ups made with a
 * code (time, account, how it signed up, network), voiding chosen sign-ups or
 * all of a period (coins taken back, never below 0; points are recounted by
 * the next points run; the accounts are told), and the coins users hold.
 */
@Injectable()
export class CoinsAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly notifier: NotifierService,
  ) {}

  async signups(codeId: string, q: Query): Promise<AdminSignupPage> {
    const rows = await this.prisma.codeSignup.findMany({
      where: {
        codeId,
        ...(q.status && { status: q.status }),
        ...(q.cursor && { id: { lt: q.cursor } }),
      },
      orderBy: { id: 'desc' },
      take: q.limit + 1,
      include: { user: { select: { id: true, name: true } } },
    });
    const page = rows.slice(0, q.limit);
    return {
      items: page.map((r) => ({
        id: r.id,
        user: r.user,
        signedUpWith: (r.signedUpWith as 'phone' | 'email' | 'google' | null) ?? null,
        ip: r.signupIp,
        status: r.status,
        coins: r.coins,
        createdAt: r.createdAt.toISOString(),
        creditedAt: r.creditedAt?.toISOString() ?? null,
        voidReason: r.voidReason,
      })),
      nextCursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async voidSignups(
    actorId: string,
    codeId: string,
    input: Void,
    ip: string | null,
  ): Promise<VoidSignupsResult> {
    const code = await this.prisma.creatorCode.findUnique({
      where: { id: codeId },
      select: { id: true },
    });
    if (!code) throw new AppError(ErrorCode.NOT_FOUND, 'Code not found.', HttpStatus.NOT_FOUND);
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const targets = await tx.codeSignup.findMany({
        where: {
          codeId,
          status: { in: ['credited', 'waiting_for_phone'] },
          ...(input.ids
            ? { id: { in: input.ids } }
            : { createdAt: { gte: new Date(input.from!), lte: new Date(input.to!) } }),
        },
        select: { id: true, userId: true, coins: true, status: true },
      });
      // Every account's coins in one go, not three queries per sign-up.
      const coinsTakenBack = await takeBackCoins(
        tx,
        targets
          .filter((t) => t.status === 'credited' && t.userId)
          .map((t) => ({ userId: t.userId!, coins: t.coins, refId: t.id })),
        'voided',
        `Creator-code bonus taken back by Adsapp: ${input.reason}`,
      );
      if (targets.length > 0) {
        await tx.codeSignup.updateMany({
          where: { id: { in: targets.map((t) => t.id) } },
          data: { status: 'voided', voidedById: actorId, voidedAt: now, voidReason: input.reason },
        });
        await tx.creatorCode.update({
          where: { id: codeId },
          data: {
            signupCount: {
              decrement: targets.filter((t) => t.status === 'credited').length,
            },
          },
        });
      }
      await logActivity(tx, {
        actorId,
        action: 'creator_code.void_signups',
        targetType: 'creator_code',
        targetId: codeId,
        after: { voided: targets.length, coinsTakenBack, reason: input.reason },
        ip,
      });
      return { targets, coinsTakenBack };
    });
    await this.notifier.notify(
      result.targets
        .filter((t) => t.userId && t.status === 'credited')
        .map((t) => ({
          userId: t.userId!,
          type: 'coins_update' as const,
          title: 'Creator-code coins taken back',
          body: `Adsapp took back a creator-code bonus: ${input.reason}`,
          link: '/profile/coins',
        })),
    );
    return { voided: result.targets.length, coinsTakenBack: result.coinsTakenBack };
  }

  /** Coins users hold and what they are worth (admin overview). */
  async held(): Promise<CoinsHeld> {
    const [sum, holders, s] = await Promise.all([
      this.prisma.user.aggregate({ _sum: { coinBalance: true } }),
      this.prisma.user.count({ where: { coinBalance: { gt: 0 } } }),
      this.settings.get(),
    ]);
    const coins = sum._sum.coinBalance ?? 0;
    return { coins, valuePaise: coins * s.coinValuePaise, holders };
  }
}
