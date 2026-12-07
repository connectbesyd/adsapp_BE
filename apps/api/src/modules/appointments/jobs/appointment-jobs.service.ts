import { Injectable, Logger } from '@nestjs/common';
import { addDaysToDate, indiaDate, indiaDayStart, tokenLabel } from '@adsapp/shared';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { NotifierService } from '../../notifications/notifier.service';
import { formatWindow, windowOf } from '../appointment.mapper';
import { customerMessage } from '../shop-appointments.service';

const BATCH = 500;

const messageInclude = {
  session: { select: { startsAt: true, endsAt: true } },
  shop: { select: { name: true } },
} as const;

/**
 * Appointment housekeeping (worker):
 *  - every 5 minutes, bookings still waiting for the shop's approval when
 *    their time comes are cancelled by the system, and the customer is told;
 *  - at 7 AM India time, every customer with a confirmed token that day gets
 *    the day alert with their time window, once (`dayAlertAt` is claimed first).
 */
@Injectable()
export class AppointmentJobsService {
  private readonly logger = new Logger(AppointmentJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: NotifierService,
  ) {}

  async expirePending(now = new Date()): Promise<number> {
    const due = await this.prisma.appointment.findMany({
      where: { status: 'pending', expectedAt: { lte: now } },
      include: messageInclude,
      take: BATCH,
    });
    if (due.length === 0) return 0;
    // Conditional: one the shop approved meanwhile is left alone.
    const { count } = await this.prisma.appointment.updateMany({
      where: { id: { in: due.map((a) => a.id) }, status: 'pending' },
      data: {
        status: 'cancelled',
        cancelledBy: 'system',
        statusReason: "The shop didn't confirm it in time.",
        decidedAt: now,
      },
    });
    const still = await this.prisma.appointment.findMany({
      where: { id: { in: due.map((a) => a.id) }, status: 'cancelled', cancelledBy: 'system' },
      select: { id: true },
    });
    const ids = new Set(still.map((a) => a.id));
    await this.notifier.notify(
      due
        .filter((a) => ids.has(a.id) && a.userId)
        .map((a) => customerMessage(a, 'cancelled', `${a.shop.name} didn't confirm it in time.`)),
    );
    if (count > 0) this.logger.log(`${count} unanswered bookings cancelled`);
    return count;
  }

  async dayAlerts(now = new Date()): Promise<number> {
    const today = indiaDate(now);
    const from = indiaDayStart(today);
    const to = indiaDayStart(addDaysToDate(today, 1));
    let sent = 0;
    for (;;) {
      const batch = await this.prisma.appointment.findMany({
        where: {
          status: 'confirmed',
          userId: { not: null },
          dayAlertAt: null,
          expectedAt: { gte: from, lt: to },
        },
        include: messageInclude,
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      if (batch.length === 0) break;
      // Claim first, so a retry never alerts twice.
      await this.prisma.appointment.updateMany({
        where: { id: { in: batch.map((a) => a.id) }, dayAlertAt: null },
        data: { dayAlertAt: now },
      });
      await this.notifier.notify(
        batch.map((a) => {
          const w = windowOf(a, a.session);
          const label = tokenLabel({ number: a.tokenNumber, isExtra: a.isExtra });
          return {
            ...customerMessage(a, 'today', null),
            title: `Today: token ${label} at ${a.shop.name}`,
            body: `Please come between ${formatWindow(w.from, w.to)}.`,
          };
        }),
      );
      sent += batch.length;
    }
    if (sent > 0) this.logger.log(`${sent} day alerts sent`);
    return sent;
  }
}
