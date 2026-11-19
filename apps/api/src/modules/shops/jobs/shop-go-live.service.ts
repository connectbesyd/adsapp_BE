import { Injectable, Logger } from '@nestjs/common';
import { MailService } from '../../../infra/mail/mail.module';
import { PrismaService } from '../../../infra/prisma/prisma.service';

/**
 * Runs in the worker when a shop's go-live wait ends (rule 3). Sets `live`
 * only if the shop is still `going_live` (an admin may have paused or
 * suspended it meanwhile), then tells the owner in-app and by email.
 * Safe to run twice: the second run changes nothing and sends nothing.
 */
@Injectable()
export class ShopGoLiveService {
  private readonly logger = new Logger(ShopGoLiveService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  /** True when this run made the shop live. */
  async run(shopId: string): Promise<boolean> {
    const now = new Date();
    const shop = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.shop.updateMany({
        where: { id: shopId, status: 'going_live' },
        data: { status: 'live', wentLiveAt: now },
      });
      if (count === 0) return null;

      const live = await tx.shop.findUniqueOrThrow({
        where: { id: shopId },
        select: { name: true, ownerId: true, owner: { select: { email: true } } },
      });
      await tx.notification.create({
        data: {
          userId: live.ownerId,
          shopId,
          type: 'shop_status',
          title: 'Your shop is live!',
          body: `${live.name} is live on Adsapp. Add your first offer and share it on WhatsApp.`,
          link: '/shop',
        },
      });
      return live;
    });
    if (!shop) {
      this.logger.log(`Shop ${shopId} is no longer going_live; go-live skipped`);
      return false;
    }

    if (shop.owner.email) {
      // The shop is already live; a failed email must not retry the job.
      await this.mail
        .send({
          to: shop.owner.email,
          subject: `${shop.name} is live on Adsapp`,
          text: `Your shop ${shop.name} is live on Adsapp! Add your first offer, then share your shop on WhatsApp.`,
        })
        .catch((error: unknown) =>
          this.logger.warn(`Go-live email for shop ${shopId} failed: ${String(error)}`),
        );
    }
    return true;
  }
}
