import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ErrorCode, type ShopStatus } from '@adsapp/shared';
import { logActivity } from '../../common/activity-log/activity-log';
import { AppError } from '../../common/errors/app-error';
import { MailService } from '../../infra/mail/mail.module';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { customerMessage } from '../appointments/shop-appointments.service';
import { NotifierService } from '../notifications/notifier.service';

export type ShopStatusAction = 'pause' | 'suspend' | 'restore';

export interface StatusActor {
  /** Null for system jobs. */
  id: string | null;
  ip?: string | null;
}

/**
 * Pause, suspend and restore a shop (A-04, A-11). The owner is told in the
 * app and by email with the reason (PRD §7
 * "Messages to the owner"). Restoring makes a published shop live again
 * (the go-live wait is skipped: a manager has just checked it) and announces
 * offers published while it was paused. Paused or suspended shops vanish
 * from browsing at once (only `live` shops are shown). Suspending also
 * cancels the shop's upcoming appointment tokens and tells the customers, so
 * nobody turns up at a suspended shop; restoring doesn't bring them back.
 */
@Injectable()
export class ShopStatusService {
  private readonly logger = new Logger(ShopStatusService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
    private readonly mail: MailService,
  ) {}

  async apply(
    shopId: string,
    action: ShopStatusAction,
    reason: string | null,
    actor: StatusActor,
  ): Promise<ShopStatus> {
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM shops WHERE id = ${shopId}::uuid FOR UPDATE`;
      const shop = await tx.shop.findUnique({
        where: { id: shopId },
        select: {
          status: true,
          statusReason: true,
          publishedAt: true,
          wentLiveAt: true,
        },
      });
      if (!shop) throw new AppError(ErrorCode.NOT_FOUND, 'Shop not found.', HttpStatus.NOT_FOUND);

      let to: ShopStatus;
      if (action === 'restore') {
        if (shop.status !== 'paused' && shop.status !== 'suspended') return null;
        to = shop.publishedAt ? 'live' : 'setting_up';
      } else {
        to = action === 'pause' ? 'paused' : 'suspended';
        if (shop.status === to) return null;
      }

      await tx.shop.update({
        where: { id: shopId },
        data: {
          status: to,
          statusReason: action === 'restore' ? null : reason,
          ...(to === 'live' && !shop.wentLiveAt && { wentLiveAt: now }),
        },
      });
      await logActivity(tx, {
        actorId: actor.id,
        action: `shop.${action}`,
        targetType: 'shop',
        targetId: shopId,
        before: { status: shop.status, statusReason: shop.statusReason },
        after: { status: to, statusReason: action === 'restore' ? null : reason },
        ip: actor.ip ?? null,
      });
      const cancelled =
        to === 'suspended'
          ? await tx.appointment.findMany({
              where: { shopId, status: { in: ['pending', 'confirmed'] }, expectedAt: { gt: now } },
              include: {
                session: { select: { startsAt: true, endsAt: true } },
                shop: { select: { name: true } },
              },
            })
          : [];
      if (cancelled.length > 0) {
        await tx.appointment.updateMany({
          where: { id: { in: cancelled.map((a) => a.id) } },
          data: {
            status: 'cancelled',
            cancelledBy: 'system',
            statusReason: 'The shop is closed for bookings.',
            decidedAt: now,
          },
        });
      }
      return { from: shop.status, to, cancelled };
    });
    if (!result) {
      const current = await this.prisma.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { status: true },
      });
      return current.status;
    }
    await this.tellOwner(shopId, action, reason);
    await this.notifier.notify(
      result.cancelled
        .filter((a) => a.userId)
        .map((a) => customerMessage(a, 'cancelled', 'The shop is closed for bookings.')),
    );
    if (result.to === 'live') await this.announcePending(shopId, now);
    return result.to;
  }

  private async tellOwner(
    shopId: string,
    action: ShopStatusAction,
    reason: string | null,
  ): Promise<void> {
    const shop = await this.prisma.shop.findUnique({
      where: { id: shopId },
      select: { name: true, ownerId: true, owner: { select: { email: true } } },
    });
    if (!shop) return;
    const title =
      action === 'restore'
        ? `${shop.name} is live again`
        : action === 'pause'
          ? `${shop.name} is paused`
          : `${shop.name} is suspended`;
    const body =
      action === 'restore'
        ? 'Your shop is visible to customers again.'
        : `${reason ?? ''} Contact support if you think this is a mistake.`.trim();
    await this.notifier.notify([
      { userId: shop.ownerId, type: 'shop_status', shopId, title, body, link: '/shop' },
    ]);
    if (shop.owner.email) {
      await this.mail
        .send({ to: shop.owner.email, subject: title, text: `${body}\n\n— Adsapp` })
        .catch((error: unknown) => this.logger.warn(`Status email failed: ${String(error)}`));
    }
  }

  /** Offers published while the shop was hidden were not announced: announce them now. */
  private async announcePending(shopId: string, now: Date): Promise<void> {
    const offers = await this.prisma.offer.findMany({
      where: { shopId, status: 'active', notifiedAt: null, validTo: { gt: now } },
      select: { id: true, validFrom: true },
    });
    for (const offer of offers)
      await this.notifier.announceOffer(offer.id, 'offer', offer.validFrom);
  }
}
